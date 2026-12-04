"use client";

// Add-data wizard — design artboards 5b ("full-screen takeover, vertical stepper · step ② files &
// parse"), 6a ("parse options · detection you can override · live error-highlighting preview") and
// 7a (the Kaggle source step, wizard/KaggleSource.tsx; Hugging Face mirrors it in
// wizard/HuggingFaceSource.tsx). 5a is superseded.
//
// What's real:
//  - Sources: My computer (files or a folder), From URL (a browser fetch — CORS-friendly hosts
//    only), Kaggle, Hugging Face (browser-direct: download Parquet or query it in place), Google
//    Drive, OneDrive and Dropbox (browser-direct sign-in, pick files, download; wizard/GoogleDriveSource.tsx,
//    OneDriveSource.tsx and DropboxSource.tsx), Cloud bucket (browser-direct: Amazon S3 and S3-compatible stores, Google Cloud Storage with an HMAC
//    key; Azure Blob is not built yet), Paste table, and Database (hands off to Connections).
//  - Duplicate detection: each file is content-hashed before upload and checked against this
//    project's blob index — "Link it" creates a dataset over the existing blob (no bytes copied),
//    "Keep copy" imports normally.
//  - Parse options for a lone CSV/TSV/PSV file: the delimiter is detected from the file's first
//    lines, every option is overridable, and the preview re-parses live, flagging rows whose cell
//    count doesn't match the header. The upload waits at "review options" so these are the settings
//    the import actually uses (large cursor-mode files only honor the delimiter). Choices persist
//    as a per-browser preference.
//  - A dropped folder becomes one structured dataset; the Structure step runs real template
//    detection over its paths and opens the Structure Manager on top of the wizard.
//  - Uploads are real import jobs, so closing the wizard never cancels them. Not built: the
//    mockup's "draft saved · resumes if you close" — a dropped File has no handle to reopen later.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getActiveProject } from "@/lib/project-store";
import { useJobStore } from "@/lib/jobs/jobStore";
import { awaitJob, cancelJobById } from "@/lib/jobs/enqueueAndAwait";
import { retryJob } from "@/lib/jobs/runner";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { hashBlob } from "@/lib/dataHub/storage/hash";
import { findDatasetsByContentHash, type DuplicateDatasetMatch } from "@/lib/dataHub/store/findDuplicateDatasets";
import { linkExistingBlobAsDataset } from "@/lib/dataHub/linkExistingContent";
import { previewDelimited, previewDelimitedFromFile, type DelimitedPreviewResult } from "@/lib/dataHub/parse/previewDelimited";
import { patternSplitFile, patternSplitToCsv } from "@/lib/dataHub/import/patternSplit";
import { detectTemplates, type TemplateDetectionResult } from "@/lib/dataHub/structure/detectTemplate";
import type { DroppedFile } from "@/lib/dataHub/dropEntries";
import { linkDatasetSource } from "@/lib/dataHub/sourceLinks";
import type { FolderIngestFile } from "@/lib/dataHub/ingestFolderDataset";
import { INLINE_THRESHOLD_BYTES, type LoadedFile } from "@/lib/dataHub/types";
import { cn } from "@/lib/utils";
import { DropZone } from "./DropZone";
import { KaggleSource, type KaggleAttachResult } from "./wizard/KaggleSource";
import { HuggingFaceSource } from "./wizard/HuggingFaceSource";
import { CloudBucketSource } from "./wizard/CloudBucketSource";
import { GoogleDriveSource } from "./wizard/GoogleDriveSource";
import { OneDriveSource } from "./wizard/OneDriveSource";
import { DropboxSource } from "./wizard/DropboxSource";
import { DRIVE_SOURCE_ID } from "./driveSourceIds";
import { driveAvailability } from "@/lib/cloudDrive/config";
import { parseDriveLink } from "@/lib/cloudDrive/links";
import { downloadDriveForReview, wantsDriveParseStep } from "@/lib/cloudDrive/reviewDownload";
import { PROVIDER_NAME, type DriveProviderId, type DriveReauth } from "@/lib/cloudDrive/types";
import { DriveSignInAgain } from "./DriveSignInAgain";
import type { DriveImportJobInput } from "@/lib/cloudDrive/importJob";
import { GenerateTable } from "./wizard/GenerateTable";
import { WebByExample } from "./wizard/WebByExample";
import { CustomConnector } from "./wizard/CustomConnector";
import { WorkbookPasswordRow } from "./wizard/WorkbookPasswordRow";
import { LiveDevicePanel } from "./wizard/LiveDevicePanel";
import { SampleDatasets } from "./wizard/SampleDatasets";
import { buildCocoShapesSample, buildRetailSample, fetchPublicSampleCsv, type SampleId } from "@/lib/dataHub/samples";
import { createEngine } from "@/lib/dataHub/engine";
import { detectLakeTables, folderFromFiles, lakeTableToParquet, readLakeTable, readParquetObjects, type LakeTableRef } from "@/lib/dataHub/lake";
import { decryptOfficeFile, isEncryptedOfficeFile, OfficePasswordError } from "@/lib/dataHub/parse/officeCrypto";
import type { HfImportJobInput } from "@/lib/huggingface/importJob";
import type { BucketImportJobInput } from "@/lib/objectStore/importJob";
import { downloadForReview, wantsParseStep } from "@/lib/objectStore/reviewDownload";
import { bucketAddress } from "@/lib/objectStore/parseLocation";
import type { BucketRef, DriveRef } from "@/lib/dataHub/model/types";
import { Callout, FieldLabel, HubButton, HubScreen, HubTopBar, Panel, Pill, SectionLabel, Spacer, Toggle, TypeBadge, hubInputClass, hubSelectClass } from "./ui/hub";
import { formatBytes } from "./ui/format";
import { ImportPaceControls, ImportProgressLine } from "./ui/ImportProgress";
import { getDownloadLimit } from "@/lib/net/importPace";
import { readBody } from "@/lib/net/readBody";

export type AddDataSource = "computer" | "url" | "kaggle" | "huggingface" | "cloud" | "googledrive" | "onedrive" | "dropbox" | "paste" | "generate" | "web" | "connector" | "samples" | "stream";
type WizardStep = 1 | 2 | 3 | 4;
type UploadRowStatus = "checking" | "duplicate" | "needs-password" | "pending-options" | "uploading" | "done" | "linked" | "error" | "cancelled";

interface ParseOverrides {
  delimiter: string;
  hasHeaderRow: boolean;
  inferTypes: boolean;
  /** null = quoting disabled entirely — see csv.ts's tokenizeDelimited. */
  quoteChar: string | null;
  encoding: string;
}

type KaggleRef = KaggleAttachResult["ref"];

interface UploadRow {
  key: string;
  file?: File;
  name: string;
  size: number;
  kind: "file" | "folder";
  folderPath?: string;
  status: UploadRowStatus;
  /** The background job doing the import, once it exists: its progress is shown on the row. */
  jobId?: string;
  datasetId?: string;
  duplicateOf?: DuplicateDatasetMatch;
  errorMessage?: string;
  kaggleRef?: KaggleRef;
  /** Where the file lives on the person's computer, when the browser gave us a handle to it. */
  sourceHandle?: FileSystemFileHandle;
  /** The bucket a file fetched for review came from: the dataset it becomes is marked with it. */
  bucketRef?: BucketRef;
  /** The same for a file fetched from Google Drive or OneDrive. */
  driveRef?: DriveRef;
  /** A drive sign-in ran out: signing in again retries the job. */
  reauth?: DriveReauth;
}

type OpenFilePickerWindow = Window & { showOpenFilePicker?: (options?: { multiple?: boolean }) => Promise<FileSystemFileHandle[]> };

const PARSE_PREFS_KEY = "dlway:addDataWizard:parsePrefs";

function loadParsePrefs(): ParseOverrides | null {
  try {
    const raw = localStorage.getItem(PARSE_PREFS_KEY);
    return raw ? (JSON.parse(raw) as ParseOverrides) : null;
  } catch {
    return null;
  }
}

function saveParsePrefs(prefs: ParseOverrides): void {
  try {
    localStorage.setItem(PARSE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // A preference, not data — losing it is fine.
  }
}

const ENCODING_OPTIONS: { value: string; label: string }[] = [
  { value: "utf-8", label: "UTF-8" },
  { value: "utf-16le", label: "UTF-16 LE" },
  { value: "utf-16be", label: "UTF-16 BE" },
  { value: "windows-1252", label: "Windows-1252" },
  { value: "iso-8859-1", label: "ISO-8859-1" },
];

const DELIMITERS: { value: string; label: string }[] = [
  { value: ",", label: "," },
  { value: "\t", label: "⇥" },
  { value: ";", label: ";" },
  { value: "|", label: "|" },
];

const SOURCES: { id: AddDataSource | "database" | "huggingface" | "cloud"; label: string; glyph: string; description: string; disabled?: string }[] = [
  { id: "computer", label: "My computer", glyph: "⌁", description: "files or whole folders, zip / tar auto-extracted, .dlway bundles imported whole" },
  { id: "samples", label: "Sample datasets", glyph: "DB", description: "Iris, Titanic, COCO shapes and retail tables — available any time" },
  { id: "stream", label: "Live stream / device", glyph: "IO", description: "sensors over USB with a live plot and labels, the camera, or a WebSocket feed" },
  { id: "url", label: "From URL", glyph: "⌗", description: "a direct link to a file on a CORS-friendly host" },
  { id: "kaggle", label: "Kaggle", glyph: "K", description: "search or paste a dataset, pulled through the Kaggle API" },
  { id: "huggingface", label: "Hugging Face", glyph: "HF", description: "Hub datasets, download Parquet or query it in place" },
  { id: "cloud", label: "Cloud bucket", glyph: "☁", description: "Amazon S3, R2, MinIO, Backblaze, Wasabi, Google Cloud Storage; your browser reads it directly. Azure Blob is not supported yet" },
  { id: "googledrive", label: "Google Drive", glyph: "GD", description: "choose files in Google's picker, or paste a share link; Sheets and Docs come in as Excel and Word" },
  { id: "onedrive", label: "OneDrive", glyph: "OD", description: "browse your files or paste a share link; personal, work and school accounts" },
  { id: "dropbox", label: "Dropbox", glyph: "DX", description: "browse your files and folders; your browser reads them straight from Dropbox" },
  { id: "database", label: "Database", glyph: "⛁", description: "Postgres, Snowflake, BigQuery… tables become datasets" },
  { id: "paste", label: "Paste table", glyph: "⎘", description: "CSV or TSV text copied from anywhere" },
  { id: "generate", label: "Make a table", glyph: "✦", description: "a blank table with chosen columns, or random data with a seed" },
  { id: "web", label: "Web page by example", glyph: "⌘", description: "type a couple of rows as a page shows them and read the rest" },
  { id: "connector", label: "Custom connector", glyph: "⌬", description: "a source described in a small JSON file, for an API DLWAY does not ship with" },
];

const SOURCE_LABEL: Record<AddDataSource, string> = { computer: "My computer", url: "From URL", kaggle: "Kaggle", huggingface: "Hugging Face", cloud: "Cloud bucket", googledrive: "Google Drive", onedrive: "OneDrive", dropbox: "Dropbox", paste: "Paste table", generate: "Make a table", web: "Web page by example", connector: "Custom connector", samples: "Sample datasets", stream: "Live stream / device" };

const DRIVE_SOURCES: Partial<Record<AddDataSource, DriveProviderId>> = { googledrive: "google", onedrive: "microsoft", dropbox: "dropbox" };

/** Why a source can't be chosen here, if it can't: a drive that isn't set up, offline, or blocked by policy. */
function sourceDisabled(entry: (typeof SOURCES)[number]): string | undefined {
  const drive = DRIVE_SOURCES[entry.id as AddDataSource];
  if (!drive) return entry.disabled;
  const availability = driveAvailability(drive);
  return availability.ok ? undefined : availability.reason;
}

function isDelimitedExt(name: string): boolean {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return ext === "csv" || ext === "tsv" || ext === "psv";
}

function commonRootName(relativePaths: string[]): string {
  const first = relativePaths[0]?.split("/")[0];
  return first && relativePaths.every((p) => p.startsWith(`${first}/`)) ? first : "Untitled dataset";
}

function filenameFromUrl(url: string): string {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop();
    return last && last.includes(".") ? decodeURIComponent(last) : "dataset.csv";
  } catch {
    return "dataset.csv";
  }
}

/** The delimiter that splits the first lines into the most, and most consistent, fields. */
function detectDelimiter(sample: string, fileName: string): string {
  const ext = fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "tsv") return "\t";
  if (ext === "psv") return "|";
  const lines = sample.split(/\r?\n/).filter((l) => l.trim()).slice(0, 12);
  let best = ",";
  let bestScore = -1;
  for (const { value } of DELIMITERS) {
    const counts = lines.map((l) => l.split(value).length - 1);
    if (counts.length === 0) continue;
    const min = Math.min(...counts);
    const score = min > 0 ? min + (counts.every((c) => c === counts[0]) ? 1000 : 0) : -1;
    if (score > bestScore) {
      bestScore = score;
      best = value;
    }
  }
  return best;
}

function fileBadge(row: Pick<UploadRow, "name" | "kind">): string {
  if (row.kind === "folder") return "FD";
  const ext = row.name.slice(row.name.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "json") return "JS";
  if (["csv", "tsv", "psv", "parquet", "xlsx", "xls", "arrow", "feather"].includes(ext)) return "TB";
  if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff"].includes(ext)) return "IM";
  if (["wav", "mp3", "flac", "ogg", "m4a"].includes(ext)) return "AU";
  if (["zip", "tar", "gz", "tgz", "rar", "7z"].includes(ext)) return "AR";
  if (["txt", "md", "jsonl", "ndjson", "pdf", "docx"].includes(ext)) return "TX";
  return ext.slice(0, 2).toUpperCase() || "··";
}

function inferPreviewType(values: (string | number)[], inferTypes: boolean): string {
  if (!inferTypes) return "string";
  const present = values.filter((v) => v !== "");
  if (present.length === 0) return "empty";
  if (present.every((v) => typeof v === "number")) return present.every((v) => Number.isInteger(v)) ? "int64" : "float64";
  if (present.every((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v))) return "datetime";
  return "string";
}

export interface AddDataWizardProps {
  onClose: () => void;
  /** `options.signal` stops the import (the file is not added); `options.onJob` is told the id of the job doing it, to show its progress. */
  addFile: (file: File, folder?: string, parseOverrides?: ParseOverrides, options?: { signal?: AbortSignal; onJob?: (jobId: string) => void }) => Promise<{ loaded: LoadedFile | null; id: string; datasetIds?: string[] }>;
  addFolderDataset: (datasetName: string, files: FolderIngestFile[], onJob?: (jobId: string) => void) => Promise<{ datasetId: string } | null>;
  /** Runs a Hugging Face download/link as a background job; resolves with the dataset. */
  addHuggingFaceDataset: (input: HfImportJobInput, onJob?: (jobId: string) => void) => Promise<{ datasetId: string } | null>;
  /** Runs a cloud-bucket download as a background job; resolves with the dataset. The input names the connection, never a key. */
  addBucketDataset: (input: BucketImportJobInput, onJob?: (jobId: string) => void) => Promise<{ datasetId: string } | null>;
  /** Runs a Google Drive / OneDrive download as a background job; resolves with the dataset. The input names the account, never a token. */
  addDriveDataset: (input: DriveImportJobInput, onJob?: (jobId: string) => void) => Promise<{ datasetId: string } | null>;
  /** Imports a .dlway bundle (every dataset and version inside it). */
  importBundleFile: (file: File) => Promise<{ datasetIds: string[]; names: string[] } | null>;
  onOpenDatabasePanel: () => void;
  onOpenStructureManager: (datasetId: string, detection?: TemplateDetectionResult) => void;
  onOpenDataset: (datasetId: string) => void;
  onNavigateToView?: (view: "dashboard" | "prepflow" | "model") => void;
  /** Opens straight on a source's Files step (the library's Kaggle / From URL entry points). */
  initialSource?: AddDataSource;
  /** With `initialSource` "huggingface": the dataset to open. */
  initialHfRepo?: string;
}

export function AddDataWizard({ onClose: dismiss, addFile, addFolderDataset, addHuggingFaceDataset, addBucketDataset, addDriveDataset, importBundleFile, onOpenDatabasePanel, onOpenStructureManager, onOpenDataset, onNavigateToView, initialSource, initialHfRepo }: AddDataWizardProps) {
  const beforeLeave = useRef<(() => Promise<boolean>) | null>(null);
  const registerBeforeLeave = useCallback((handler: (() => Promise<boolean>) | null) => { beforeLeave.current = handler; }, []);
  const onClose = useCallback(async () => { if (beforeLeave.current && !(await beforeLeave.current())) return; dismiss(); }, [dismiss]);
  const [step, setStep] = useState<WizardStep>(initialSource ? 2 : 1);
  const goStep = useCallback(async (next: WizardStep) => { if (beforeLeave.current && !(await beforeLeave.current())) return; setStep(next); }, []);
  const [source, setSource] = useState<AddDataSource | null>(initialSource ?? null);
  const [uploadRows, setUploadRows] = useState<UploadRow[]>([]);
  const [createdDatasets, setCreatedDatasets] = useState<{ id: string; name: string }[]>([]);
  const [folderDatasetId, setFolderDatasetId] = useState<string | null>(null);
  const [folderIngestPaths, setFolderIngestPaths] = useState<string[] | null>(null);
  const [kaggleUser, setKaggleUser] = useState<string | null>(null);
  const [kagglePanelOpen, setKagglePanelOpen] = useState(true);
  const [hfUser, setHfUser] = useState<string | null>(null);
  const [hfPanelOpen, setHfPanelOpen] = useState(true);
  const [cloudBucket, setCloudBucket] = useState<string | null>(null);
  const [cloudPanelOpen, setCloudPanelOpen] = useState(true);
  /** A bucket address handed over from From URL: the cloud step opens with it filled in. */
  const [cloudLink, setCloudLink] = useState<string | null>(null);
  const [driveAccount, setDriveAccount] = useState<string | null>(null);
  const [drivePanelOpen, setDrivePanelOpen] = useState(true);
  /** A drive share link handed over from From URL. */
  const [driveLink, setDriveLink] = useState<string | null>(null);

  const [parseDelimiter, setParseDelimiter] = useState(() => loadParsePrefs()?.delimiter ?? ",");
  const [parseHasHeaderRow, setParseHasHeaderRow] = useState(() => loadParsePrefs()?.hasHeaderRow ?? true);
  const [parseInferTypes, setParseInferTypes] = useState(() => loadParsePrefs()?.inferTypes ?? true);
  const [parseQuoteChar, setParseQuoteChar] = useState<string | null>(() => {
    const stored = loadParsePrefs();
    return stored ? stored.quoteChar : '"';
  });
  const [parseEncoding, setParseEncoding] = useState(() => loadParsePrefs()?.encoding ?? "utf-8");
  const [customDelimiterOpen, setCustomDelimiterOpen] = useState(false);
  // A regular expression the lines are cut at, instead of a one-character delimiter (runs of spaces, " - "). The file is read as text, cut, and imported as comma-separated.
  const [parsePattern, setParsePattern] = useState("");
  const [patternError, setPatternError] = useState<string | null>(null);
  const [detected, setDetected] = useState<{ forKey: string; delimiter: string } | null>(null);
  const [parsePreview, setParsePreview] = useState<(DelimitedPreviewResult & { forKey: string }) | null>(null);
  const [showOnlyErrors, setShowOnlyErrors] = useState(false);

  const [urlInput, setUrlInput] = useState("");
  const [urlBusy, setUrlBusy] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  // A link's download can be stopped, and shows how far it is.
  const urlAbort = useRef<AbortController | null>(null);
  const [urlProgress, setUrlProgress] = useState<{ done: number; total?: number } | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [pasteName, setPasteName] = useState("");
  const [collectionInput, setCollectionInput] = useState("");
  const [addedToCollection, setAddedToCollection] = useState<string | null>(null);

  const filesInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  // One AbortController per file being imported: Cancel on its row aborts it.
  const importControllers = useRef(new Map<string, AbortController>());
  /** For a file that came from a download kept in browser storage (Kaggle): what clears that download once the file is in the library. */
  const releaseDownloads = useRef(new Map<string, () => Promise<void>>());
  // A row's import is stopped through its AbortController (a file) or its job (a folder, Hugging Face, a bucket).
  const cancelImport = useCallback((key: string, jobId?: string) => {
    const controller = importControllers.current.get(key);
    if (controller) controller.abort();
    else if (jobId) cancelJobById(jobId);
  }, []);
  /** The row's final status for a job that gave nothing back: stopped by the person, or failed. */
  const jobEnded = (jobId: string | undefined, failure: string): Partial<UploadRow> =>
    jobId && useJobStore.getState().jobs[jobId]?.state === "cancelled" ? { status: "cancelled" } : { status: "error", errorMessage: failure };

  const streamingDelimited = uploadRows.length === 1 && isDelimitedExt(uploadRows[0].name) && (uploadRows[0].file?.size ?? 0) > INLINE_THRESHOLD_BYTES;
  const currentParseOverrides = useMemo<ParseOverrides>(
    () => ({ delimiter: parseDelimiter, hasHeaderRow: streamingDelimited ? true : parseHasHeaderRow, inferTypes: streamingDelimited ? true : parseInferTypes, quoteChar: streamingDelimited ? '"' : parseQuoteChar, encoding: streamingDelimited ? "utf-8" : parseEncoding }),
    [parseDelimiter, parseHasHeaderRow, parseInferTypes, parseQuoteChar, parseEncoding, streamingDelimited],
  );
  useEffect(() => saveParsePrefs(currentParseOverrides), [currentParseOverrides]);

  const existingCollections = useDatasetStore((s) => {
    const names = new Set<string>();
    for (const id of s.datasetOrder) for (const t of s.datasets[id]?.tags ?? []) names.add(t);
    return [...names].sort().join("\n");
  });

  const updateRow = (key: string, patch: Partial<UploadRow>) => setUploadRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  /** Imports a file with the parse options on screen; with a split pattern, the file is first cut at the pattern and handed on as comma-separated text. */
  const importWithOptions = async (row: { key: string; file?: File; folderPath?: string; kaggleRef?: KaggleRef; sourceHandle?: FileSystemFileHandle; bucketRef?: BucketRef; driveRef?: DriveRef }, overrides: ParseOverrides | undefined) => {
    if (!row.file) return;
    if (overrides && parsePattern.trim() !== "") {
      try {
        const converted = await patternSplitFile(row.file, { pattern: parsePattern, hasHeaderRow: overrides.hasHeaderRow, encoding: overrides.encoding });
        await uploadFresh(row.key, converted, row.folderPath, { ...overrides, delimiter: ",", hasHeaderRow: true, quoteChar: '"', encoding: "utf-8" }, row.kaggleRef, row.sourceHandle, row.bucketRef, row.driveRef);
      } catch (err) {
        updateRow(row.key, { status: "error", errorMessage: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    await uploadFresh(row.key, row.file, row.folderPath, overrides, row.kaggleRef, row.sourceHandle, row.bucketRef, row.driveRef);
  };

  const uploadFresh = useCallback(
    async (key: string, file: File, folderPath?: string, parseOverrides?: ParseOverrides, kaggleRef?: KaggleRef, sourceHandle?: FileSystemFileHandle, bucketRef?: BucketRef, driveRef?: DriveRef) => {
      updateRow(key, { status: "uploading", jobId: undefined });
      const controller = new AbortController();
      importControllers.current.set(key, controller);
      const { loaded, id, datasetIds } = await addFile(file, folderPath, parseOverrides, { signal: controller.signal, onJob: (jobId) => updateRow(key, { jobId }) });
      importControllers.current.delete(key);
      if (!(loaded && id) && controller.signal.aborted) {
        updateRow(key, { status: "cancelled" });
        return;
      }
      if (loaded && id) {
        updateRow(key, { status: "done", datasetId: id });
        // The file is in the library now: the download it was fetched into is not needed any more. (A cancelled or failed import keeps it, so trying again does not download it again.)
        const release = releaseDownloads.current.get(key);
        releaseDownloads.current.delete(key);
        if (release) void release().catch(() => {});
        const importedIds = datasetIds ?? [id];
        // The dataset is a copy; remembering where it came from lets Studio notice if the original is
        // deleted from the computer (lib/dataHub/sourceWatch.ts).
        const projectId = getActiveProject()?.id;
        if (sourceHandle && projectId) for (const datasetId of importedIds) void linkDatasetSource(projectId, datasetId, sourceHandle).catch(() => {});
        setCreatedDatasets((prev) => [...prev, ...importedIds.map(datasetId => ({ id: datasetId, name: useDatasetStore.getState().datasets[datasetId]?.name ?? loaded.name }))]);
        if (kaggleRef) {
          await Promise.all(importedIds.map(datasetId => useDatasetStore
            .getState()
            .setDatasetKaggleOrigin(datasetId, { ...kaggleRef, importedAt: Date.now() })
            .catch(() => {})));
        }
        // A file fetched from a bucket for review: the dataset still says which bucket it came from, so it can be checked for updates there.
        if (bucketRef) {
          await Promise.all(importedIds.map((datasetId) => useDatasetStore.getState().setDatasetBucketOrigin(datasetId, { ...bucketRef, importedAt: Date.now() }).catch(() => {})));
        }
        if (driveRef) {
          await Promise.all(importedIds.map((datasetId) => useDatasetStore.getState().setDatasetDriveOrigin(datasetId, { ...driveRef, importedAt: Date.now() }).catch(() => {})));
        }
      } else {
        updateRow(key, { status: "error", errorMessage: "Import failed, the Jobs screen has the details." });
      }
    },
    [addFile],
  );

  /** `awaitOptions` pauses a lone delimited file at "review options" so the parse settings shown are
   *  the ones the import uses; multi-file drops upload immediately. */
  const handleAddSingleFile = useCallback(
    async (file: File, folderPath?: string, awaitOptions = false, kaggleRef?: KaggleRef, sourceHandle?: FileSystemFileHandle, releaseDownload?: () => Promise<void>, bucketRef?: BucketRef, driveRef?: DriveRef) => {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      if (releaseDownload) releaseDownloads.current.set(key, releaseDownload);
      if (file.name.toLowerCase().endsWith(".dlway")) {
        setUploadRows((prev) => [...prev, { key, file, name: file.name, size: file.size, kind: "file", status: "uploading" }]);
        const imported = await importBundleFile(file);
        if (imported && imported.datasetIds.length > 0) {
          updateRow(key, { status: "done", datasetId: imported.datasetIds[0] });
          setCreatedDatasets((prev) => [...prev, ...imported.datasetIds.map((id, i) => ({ id, name: imported.names[i] }))]);
        } else {
          updateRow(key, { status: "error", errorMessage: "The bundle couldn't be imported. The Jobs screen has the details." });
        }
        return;
      }
      setUploadRows((prev) => [...prev, { key, file, name: file.name, size: file.size, kind: "file", folderPath, status: "checking", kaggleRef, sourceHandle, bucketRef, driveRef }]);
      const projectId = getActiveProject()?.id;
      if (!projectId) {
        updateRow(key, { status: "error", errorMessage: "No active project." });
        return;
      }
      try {
        const matches = await findDatasetsByContentHash(projectId, await hashBlob(file));
        if (matches.length > 0) {
          updateRow(key, { status: "duplicate", duplicateOf: matches[0] });
          return;
        }
      } catch {
        // The dedup check is a convenience — never block a real import on it.
      }
      // A workbook locked with a password waits for the password; it is opened in the browser and imported as an ordinary workbook.
      if (/\.(xlsx|xlsm|xlsb)$/i.test(file.name) && file.size < 200 * 1024 * 1024) {
        try {
          const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
          if (head[0] === 0xd0 && head[1] === 0xcf && isEncryptedOfficeFile(new Uint8Array(await file.arrayBuffer()))) {
            updateRow(key, { status: "needs-password" });
            return;
          }
        } catch {
          // an unreadable file is reported by the import itself
        }
      }
      if (awaitOptions && isDelimitedExt(file.name)) {
        updateRow(key, { status: "pending-options" });
        return;
      }
      await uploadFresh(key, file, folderPath, undefined, kaggleRef, sourceHandle, bucketRef, driveRef);
    },
    [uploadFresh, importBundleFile],
  );

  /** A dropped folder that is a Delta Lake or Iceberg table: the files the log or metadata says are live are read in place and kept as one Parquet dataset (the newest version). */
  const importLakeTables = useCallback(
    async (files: FolderIngestFile[], tables: LakeTableRef[]) => {
      const folder = folderFromFiles(files.map((f) => ({ relativePath: f.relativePath, file: f.file })));
      const engine = await createEngine();
      try {
        for (const ref of tables) {
          const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
          const label = `${ref.name} (${ref.format === "delta" ? "Delta Lake" : "Iceberg"})`;
          setUploadRows((prev) => [...prev, { key, name: label, size: 0, kind: "folder", status: "uploading" }]);
          try {
            const table = await readLakeTable(folder, ref, { parquetRows: readParquetObjects });
            const out = await lakeTableToParquet(engine, folder, table);
            setUploadRows((prev) => prev.filter((r) => r.key !== key));
            await handleAddSingleFile(new File([out.bytes as BlobPart], `${ref.name}.parquet`, { type: "application/vnd.apache.parquet" }), undefined, false);
          } catch (err) {
            updateRow(key, { status: "error", errorMessage: err instanceof Error ? err.message : String(err) });
          }
        }
      } finally {
        await engine.close().catch(() => {});
      }
    },
    [handleAddSingleFile],
  );

  const handleFolderDrop = useCallback(
    async (dropped: DroppedFile[]) => {
      const files: FolderIngestFile[] = dropped.map((d) => ({ file: d.file, relativePath: d.folderPath ? `${d.folderPath}/${d.file.name}` : d.file.name }));
      const lakeTables = detectLakeTables(files.map((f) => f.relativePath));
      if (lakeTables.length > 0) {
        await importLakeTables(files, lakeTables);
        return;
      }
      const root = commonRootName(files.map((f) => f.relativePath));
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setFolderIngestPaths(files.map((f) => f.relativePath));
      setUploadRows((prev) => [...prev, { key, name: root, size: files.reduce((s, f) => s + f.file.size, 0), kind: "folder", status: "uploading" }]);
      let jobId: string | undefined;
      const result = await addFolderDataset(root, files, (id) => {
        jobId = id;
        updateRow(key, { jobId: id });
      });
      if (result) {
        updateRow(key, { status: "done", datasetId: result.datasetId });
        setCreatedDatasets((prev) => [...prev, { id: result.datasetId, name: root }]);
        setFolderDatasetId(result.datasetId);
      } else {
        updateRow(key, jobEnded(jobId, "Adding the folder failed. The Jobs screen has the details."));
      }
    },
    [addFolderDataset, importLakeTables],
  );

  const handleFilesDropped = useCallback(
    (dropped: DroppedFile[]) => {
      if (dropped.length === 0) return;
      setSource((s) => s ?? "computer");
      setStep(2);
      if (dropped.some((d) => d.folderPath)) void handleFolderDrop(dropped);
      else if (dropped.length === 1) void handleAddSingleFile(dropped[0].file, undefined, true, undefined, dropped[0].handle);
      else for (const d of dropped) void handleAddSingleFile(d.file, undefined, false, undefined, d.handle);
    },
    [handleFolderDrop, handleAddSingleFile, setStep],
  );

  /** "Browse files": the browser's file picker where it has one that hands back handles (Chromium), so a
   *  file can be tracked after it is imported; otherwise — or if the picker refuses — the plain input. */
  const browseFiles = useCallback(async () => {
    const picker = (window as OpenFilePickerWindow).showOpenFilePicker;
    if (picker) {
      try {
        const handles = await picker.call(window, { multiple: true });
        handleFilesDropped(await Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle }))));
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        // A folder the browser won't let a page read, or a picker that is exposed but refused: the input still works.
      }
    }
    filesInputRef.current?.click();
  }, [handleFilesDropped]);

  const handleLinkIt = useCallback(async (row: UploadRow) => {
    const projectId = getActiveProject()?.id;
    if (!row.file || !row.duplicateOf || !projectId) return;
    updateRow(row.key, { status: "uploading" });
    try {
      const result = await linkExistingBlobAsDataset(projectId, row.file, await hashBlob(row.file), row.name);
      updateRow(row.key, { status: "linked", datasetId: result.datasetId });
      setCreatedDatasets((prev) => [...prev, { id: result.datasetId, name: row.name }]);
    } catch {
      updateRow(row.key, { status: "error", errorMessage: "Linking the existing content failed." });
    }
  }, []);

  const fetchUrl = async () => {
    const trimmed = urlInput.trim();
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      setUrlError("That doesn't look like a valid URL.");
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      setUrlError(bucketAddress(trimmed) ? "That is a bucket address, which a browser cannot fetch as it is. Open it as a cloud bucket (below)." : "Only http:// and https:// links are supported.");
      return;
    }
    setUrlBusy(true);
    setUrlError(null);
    setUrlProgress({ done: 0 });
    const controller = new AbortController();
    urlAbort.current = controller;
    let lastShown = 0;
    try {
      const res = await fetch(trimmed, { signal: controller.signal });
      if (!res.ok) throw new Error(`The server answered ${res.status} ${res.statusText}.`);
      const blob = await readBody(res, {
        signal: controller.signal,
        bytesPerSecond: getDownloadLimit(),
        onProgress: (done, total) => {
          const now = Date.now();
          if (now - lastShown < 200 && !(total && done >= total)) return;
          lastShown = now;
          setUrlProgress({ done, total });
        },
      });
      setUrlInput("");
      await handleAddSingleFile(new File([blob], filenameFromUrl(trimmed), { type: blob.type }), undefined, true);
    } catch (err) {
      if (controller.signal.aborted) {
        setUrlError("Cancelled. Nothing was downloaded.");
        return;
      }
      setUrlError(
        err instanceof TypeError
          ? "The browser couldn't fetch that link, usually the host doesn't allow cross-origin downloads. Raw-file hosts like raw.githubusercontent.com work; for others, download the file and drop it here."
          : err instanceof Error
            ? err.message
            : String(err),
      );
    } finally {
      urlAbort.current = null;
      setUrlProgress(null);
      setUrlBusy(false);
    }
  };

  const addPastedTable = () => {
    const text = pasteText.trim();
    if (!text) return;
    const firstLine = text.split(/\r?\n/)[0] ?? "";
    const ext = firstLine.includes("\t") && !firstLine.includes(",") ? "tsv" : "csv";
    const base = (pasteName.trim() || "pasted-table").replace(/\.(csv|tsv)$/i, "");
    void handleAddSingleFile(new File([`${text}\n`], `${base}.${ext}`, { type: ext === "tsv" ? "text/tab-separated-values" : "text/csv" }), undefined, true);
    setPasteText("");
    setPasteName("");
  };

  const driveUrl = parseDriveLink(urlInput);
  const soleFileRow = uploadRows.length === 1 && uploadRows[0].kind === "file" ? uploadRows[0] : null;
  const soleDelimitedKey = soleFileRow?.file && isDelimitedExt(soleFileRow.name) ? soleFileRow.key : null;

  // Detect the delimiter once per lone delimited file, from its first lines.
  useEffect(() => {
    if (!soleDelimitedKey || !soleFileRow?.file || detected?.forKey === soleDelimitedKey) return;
    let cancelled = false;
    const file = soleFileRow.file;
    void file
      .slice(0, 64 * 1024)
      .text()
      .then((text) => {
        if (cancelled) return;
        const delimiter = detectDelimiter(text, file.name);
        setDetected({ forKey: soleDelimitedKey, delimiter });
        setParseDelimiter(delimiter);
      });
    return () => {
      cancelled = true;
    };
  }, [soleDelimitedKey, soleFileRow, detected]);

  useEffect(() => {
    if (!soleDelimitedKey || !soleFileRow?.file) return;
    let cancelled = false;
    if (parsePattern.trim() !== "") {
      void soleFileRow.file
        .slice(0, 256 * 1024)
        .arrayBuffer()
        .then((buffer) => {
          if (cancelled) return;
          try {
            const { csv } = patternSplitToCsv(new TextDecoder(currentParseOverrides.encoding || "utf-8").decode(buffer), { pattern: parsePattern, hasHeaderRow: currentParseOverrides.hasHeaderRow });
            setPatternError(null);
            setParsePreview({ ...previewDelimited(csv, { delimiter: ",", hasHeaderRow: true, inferTypes: currentParseOverrides.inferTypes }), forKey: soleDelimitedKey });
          } catch (err) {
            setPatternError(err instanceof Error ? err.message : String(err));
          }
        });
      return () => {
        cancelled = true;
      };
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- no pattern in use: any earlier complaint about it goes
    setPatternError(null);
    void previewDelimitedFromFile(soleFileRow.file, currentParseOverrides).then((result) => {
      if (!cancelled) setParsePreview({ ...result, forKey: soleDelimitedKey });
    });
    return () => {
      cancelled = true;
    };
  }, [soleDelimitedKey, soleFileRow, currentParseOverrides, parsePattern]);

  const showParsePanel = !!soleDelimitedKey;
  const preview = showParsePanel && parsePreview?.forKey === soleDelimitedKey ? parsePreview : null;
  const detectedDelimiter = detected?.forKey === soleDelimitedKey ? detected.delimiter : null;

  const detections = useMemo(() => (folderIngestPaths ? detectTemplates(folderIngestPaths) : []), [folderIngestPaths]);
  const topDetection = detections[0] ?? null;

  const pendingRow = uploadRows.find((r) => r.status === "pending-options") ?? null;
  const blocked = uploadRows.some((r) => r.status === "checking" || r.status === "duplicate" || r.status === "needs-password");

  /** Opens a locked workbook with the password and imports what is inside; gives back a sentence when it could not be opened. */
  const unlockWorkbook = async (row: UploadRow, password: string): Promise<string | null> => {
    if (!row.file) return "The file is no longer available.";
    try {
      const opened = await decryptOfficeFile(new Uint8Array(await row.file.arrayBuffer()), password);
      const plain = new File([opened as BlobPart], row.file.name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      updateRow(row.key, { file: plain, size: plain.size });
      await uploadFresh(row.key, plain, row.folderPath, undefined, row.kaggleRef, row.sourceHandle, row.bucketRef, row.driveRef);
      return null;
    } catch (err) {
      return err instanceof OfficePasswordError ? err.message : `The workbook could not be opened: ${err instanceof Error ? err.message : String(err)}`;
    }
  };
  const totalBytes = uploadRows.reduce((sum, r) => sum + r.size, 0);
  const readyCount = uploadRows.filter((r) => r.status === "done" || r.status === "linked").length;
  const uploadingCount = uploadRows.filter((r) => r.status === "uploading").length;

  const goBack = () => goStep(step === 4 && !folderDatasetId ? 2 : Math.max(1, step - 1) as WizardStep);

  const chooseSource = async (id: (typeof SOURCES)[number]["id"]) => {
    if (beforeLeave.current && !(await beforeLeave.current())) return;
    if (id === "database") {
      onClose();
      onOpenDatabasePanel();
      return;
    }
    setSource(id);
    if (id === "kaggle") setKagglePanelOpen(true);
    if (id === "huggingface") setHfPanelOpen(true);
    if (id === "cloud") setCloudPanelOpen(true);
    if (id === "googledrive" || id === "onedrive" || id === "dropbox") setDrivePanelOpen(true);
    setStep(2);
  };

  const resetToDetected = () => {
    if (detectedDelimiter) setParseDelimiter(detectedDelimiter);
    setParseHasHeaderRow(true);
    setParseInferTypes(true);
    setParseQuoteChar('"');
    setParseEncoding("utf-8");
    setCustomDelimiterOpen(false);
  };

  /** One job per dataset; a lone small CSV is fetched first and gets the parse options step, as a file dropped from the computer does. */
  const importFromDrive = async (inputs: DriveImportJobInput[]) => {
    if (inputs.length === 0) return;
    if (inputs.length === 1 && wantsDriveParseStep(inputs[0])) {
      const { file, driveRef } = await downloadDriveForReview(inputs[0]);
      setDrivePanelOpen(false);
      await handleAddSingleFile(file, undefined, true, undefined, undefined, undefined, undefined, driveRef);
      return;
    }
    setDrivePanelOpen(false);
    await Promise.all(
      inputs.map(async (input) => {
        const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const size = input.items.reduce((s, i) => s + i.size, 0);
        const name = input.layout === "single" ? input.items[0].path : input.datasetName;
        setUploadRows((prev) => [...prev, { key, name, size, kind: input.layout === "folder" ? "folder" : "file", status: "uploading" }]);
        let jobId: string | undefined;
        const result = await addDriveDataset(input, (id) => {
          jobId = id;
          updateRow(key, { jobId: id });
        });
        driveJobEnded(key, input.layout === "single" ? name : input.datasetName, input.provider, jobId, result?.datasetId);
      }),
    );
  };

  /** A drive import's end on its row: done, or what went wrong (with "Sign in again" when that is what it needs). */
  const driveJobEnded = (key: string, name: string, provider: DriveProviderId, jobId: string | undefined, datasetId: string | undefined) => {
    if (datasetId) {
      updateRow(key, { status: "done", datasetId, reauth: undefined, errorMessage: undefined });
      const made = useDatasetStore.getState().datasets[datasetId]?.name;
      setCreatedDatasets((prev) => [...prev, { id: datasetId, name: made ?? name }]);
      return;
    }
    const job = jobId ? useJobStore.getState().jobs[jobId] : undefined;
    updateRow(key, { ...jobEnded(jobId, job?.error?.message ?? `The ${PROVIDER_NAME[provider]} import failed. The Jobs screen has the details.`), reauth: job?.error?.reauth, jobId });
  };

  const retryDriveRow = (row: UploadRow) => {
    if (!row.jobId || !row.reauth) return;
    const { jobId, reauth } = row;
    updateRow(row.key, { status: "uploading", reauth: undefined, errorMessage: undefined });
    retryJob(jobId);
    void awaitJob(jobId).then((job) => {
      const result = job.state === "done" ? (job.resultRefs as { folderResult?: { datasetId: string } } | undefined)?.folderResult?.datasetId : undefined;
      driveJobEnded(row.key, row.name, reauth.provider, jobId, result);
    });
  };

  const stepMeta: { n: WizardStep; label: string; sub: ReactNode; accent?: boolean; skipped?: boolean }[] = [
    { n: 1, label: "Source", sub: source ? SOURCE_LABEL[source] : "where the data lives" },
    {
      n: 2,
      label: source === "stream" ? "Connect & capture" : source === "samples" ? "Choose samples" : "Files & parse",
      sub:
        uploadRows.length > 0 ? (
          <>
            {formatBytes(totalBytes)} across {uploadRows.length} item{uploadRows.length === 1 ? "" : "s"}
            <br />
            {pendingRow ? "review parse options" : showParsePanel ? "parse options auto-detected" : readyCount === uploadRows.length ? "all imported" : "importing…"}
          </>
        ) : (
          "pick what to attach"
        ),
    },
    {
      n: 3,
      label: "Structure",
      sub: folderDatasetId || folderIngestPaths ? (topDetection ? <>will open: {topDetection.templateName} detected ({Math.round(topDetection.confidence * 100)}%)</> : "folder, map roles by hand") : step > 2 ? "skipped, flat files" : "if a complex layout is detected",
      accent: !!topDetection && step <= 2,
      skipped: !folderIngestPaths && step > 2,
    },
    { n: 4, label: "Confirm", sub: "name, collection, visibility" },
  ];

  const primaryAction = (() => {
    if (step === 2) {
      if (pendingRow) return { label: "Import with these settings →", disabled: false };
      return {
        label: folderIngestPaths ? "Continue to structure →" : "Continue to confirm →",
        disabled: (source === "stream" || source === "samples" ? createdDatasets.length === 0 : uploadRows.length === 0) || blocked,
      };
    }
    if (step === 3) return { label: "Open structure manager →", disabled: !folderDatasetId };
    if (step === 4) return { label: createdDatasets.length === 1 ? "Open dataset →" : "Done", disabled: false };
    return null;
  })();

  const runPrimaryAction = () => {
    if (step === 2) {
      if (pendingRow) void importWithOptions(pendingRow, currentParseOverrides);
      else void goStep(folderIngestPaths ? 3 : 4);
    } else if (step === 3 && folderDatasetId) onOpenStructureManager(folderDatasetId, topDetection ?? undefined);
    else if (step === 4) {
      if (createdDatasets.length === 1) onOpenDataset(createdDatasets[0].id);
      else void onClose();
    }
  };

  const footerSummary =
    step === 2
      ? (source === "stream" || source === "samples") && createdDatasets.length > 0
        ? `${createdDatasets.length} saved dataset${createdDatasets.length === 1 ? "" : "s"} in the library`
        : uploadRows.length === 0
        ? "nothing added yet"
        : pendingRow && preview
          ? `${preview.sampledDataRowCount.toLocaleString()}+ rows sampled · ${preview.headers.length} columns · ${preview.rowErrors.length} parse error${preview.rowErrors.length === 1 ? "" : "s"} in the preview`
          : `${uploadRows.length} item${uploadRows.length === 1 ? "" : "s"} · ${formatBytes(totalBytes)} · ${readyCount} ready${uploadingCount > 0 ? ", you can continue while the rest finish" : ""}`
      : step === 3
        ? "the structure manager opens on top, close it to come back here"
        : step === 4
          ? `${createdDatasets.length} dataset${createdDatasets.length === 1 ? "" : "s"} in the library`
          : "or drop files anywhere on this page";

  return (
    <HubScreen background="glow">
      <input
        ref={filesInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          handleFilesDropped(Array.from(e.target.files ?? []).map((file) => ({ file })));
          e.target.value = "";
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: "" } as Record<string, string>)}
        className="hidden"
        onChange={(e) => {
          handleFilesDropped(
            Array.from(e.target.files ?? []).map((file) => {
              const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
              const idx = rel ? rel.lastIndexOf("/") : -1;
              return { file, folderPath: idx > 0 ? rel!.slice(0, idx) : undefined };
            }),
          );
          e.target.value = "";
        }}
      />

      <HubTopBar size="xl" crumbs={[{ label: "DataHub", onClick: onClose }, { label: "Add data", strong: true }]} onClose={onClose} closeTitle="Live captures stop and save when closed. File imports already started keep running while this tab stays open.">
        <Spacer />
        {source && DRIVE_SOURCES[source] && driveAccount ? (
          <span className="flex items-center gap-[7px] rounded-full border border-border px-3 py-1 text-[11.5px] text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-hub-success" />
            {SOURCE_LABEL[source]} · connected as <span className="font-semibold text-foreground/90">{driveAccount}</span>
          </span>
        ) : source === "huggingface" && hfUser ? (
          <span className="flex items-center gap-[7px] rounded-full border border-border px-3 py-1 text-[11.5px] text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-hub-success" />
            Hugging Face · connected as <span className="font-semibold text-foreground/90">@{hfUser}</span>
          </span>
        ) : source === "cloud" && cloudBucket ? (
          <span className="flex items-center gap-[7px] rounded-full border border-border px-3 py-1 text-[11.5px] text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-hub-success" />
            Cloud bucket · connected to <span className="font-semibold text-foreground/90">{cloudBucket}</span>
          </span>
        ) : source === "kaggle" && kaggleUser ? (
          <span className="flex items-center gap-[7px] rounded-full border border-border px-3 py-1 text-[11.5px] text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-hub-success" />
            Kaggle · connected as <span className="font-semibold text-foreground/90">@{kaggleUser}</span>
          </span>
        ) : (
          <span className="text-[12.5px] text-muted-foreground">{source === "stream" ? "A sensor recording keeps going after this screen closes; a raw capture stops and saves." : "you can leave this screen, but keep this tab open until imports finish"}</span>
        )}
      </HubTopBar>

      <DropZone onFiles={handleFilesDropped} className="flex min-h-0 flex-1 items-stretch">
        {/* ── Stepper ── */}
        <div className="hidden w-[300px] shrink-0 flex-col py-[34px] pl-11 lg:flex">
          {stepMeta.map((s, i) => {
            const done = s.n < step && !s.skipped;
            const current = s.n === step;
            const navigable = s.n < step && !s.skipped;
            return (
              <div key={s.n} className="flex gap-4">
                <div className="flex flex-col items-center">
                  <button
                    type="button"
                    disabled={!navigable}
                    onClick={() => navigable && void goStep(s.n)}
                    className={cn(
                      "grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full text-xs",
                      done && "bg-hub-success/15 text-hub-success hover:ring-2 hover:ring-hub-success/30",
                      current && "hub-gradient font-bold text-primary-foreground shadow-[0_0_18px_hsl(var(--primary)/0.5)]",
                      !done && !current && (s.accent ? "border border-primary/50 text-primary" : "border border-border text-muted-foreground"),
                    )}
                  >
                    {done ? "✓" : s.n}
                  </button>
                  {i < stepMeta.length - 1 && <span className={cn("w-px flex-1", done ? "bg-gradient-to-b from-hub-success/50 to-primary/50" : "bg-border")} />}
                </div>
                <div className={cn("pt-[3px]", i < stepMeta.length - 1 && "pb-[30px]")}>
                  <button
                    type="button"
                    disabled={!navigable}
                    onClick={() => navigable && void goStep(s.n)}
                    className={cn(
                      "text-left",
                      current ? "font-display text-[15px] font-semibold" : "text-[13.5px] font-semibold",
                      done ? "text-foreground/70 hover:text-foreground" : !current && (s.accent ? "text-foreground/90" : "text-muted-foreground"),
                    )}
                  >
                    {s.label}
                  </button>
                  <div className={cn("mt-0.5 text-[11.5px] leading-normal", s.accent ? "text-primary" : current ? "text-muted-foreground" : "text-muted-foreground/70")}>{s.sub}</div>
                </div>
              </div>
            );
          })}
        </div>

        {/* ── Step content ── */}
        <div className="flex min-w-0 flex-1 justify-center overflow-y-auto">
          <div className={cn("flex h-fit min-h-full w-full flex-col gap-[18px] px-5 pb-8 pt-[34px]", step === 2 && ((source === "kaggle" && kagglePanelOpen) || (source === "huggingface" && hfPanelOpen) || (source === "cloud" && cloudPanelOpen) || (source && DRIVE_SOURCES[source] && drivePanelOpen)) ? "max-w-[1000px]" : "max-w-[780px]")}>
            {step === 1 && (
              <>
                <div className="flex flex-col gap-2">
                  <h2 className="font-display text-[26px] font-semibold tracking-[-0.01em]">Where is your data?</h2>
                  <span className="text-[13px] text-muted-foreground">Everything you add becomes a versioned dataset in the library, or drop files anywhere on this page.</span>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {SOURCES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      disabled={!!sourceDisabled(s)}
                      title={sourceDisabled(s)}
                      onClick={() => chooseSource(s.id)}
                      className="flex items-center gap-3.5 rounded-xl border border-border bg-card/55 px-4 py-3.5 text-left transition-colors hover:border-primary/45 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-border"
                    >
                      <TypeBadge label={s.glyph} size={34} tone={s.id === "kaggle" || s.id === "database" ? "magenta" : "accent"} />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-[13.5px] font-semibold">{s.label}</span>
                        <span className="text-[11.5px] text-muted-foreground">{sourceDisabled(s) ?? s.description}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {step === 2 && (
              <>
                {!(source === "kaggle" && kagglePanelOpen) && !(source === "huggingface" && hfPanelOpen) && !(source === "cloud" && cloudPanelOpen) && !(source && DRIVE_SOURCES[source] && drivePanelOpen) && (
                  <div className="flex flex-col gap-2">
                    <h2 className="font-display text-[26px] font-semibold tracking-[-0.01em]">{source === "stream" ? "Live stream / device" : source === "samples" ? "Sample datasets" : pendingRow ? "Parse options" : "Files & parse"}</h2>
                    <SourcePills source={source} onChoose={chooseSource} />
                  </div>
                )}

                {source && DRIVE_SOURCES[source] && drivePanelOpen ? (
                  <>
                    <SourcePills source={source} onChoose={chooseSource} />
                    {source === "googledrive" ? (
                      <GoogleDriveSource key={driveLink ?? "google"} initialLink={driveLink ?? undefined} onAccountChange={setDriveAccount} onImport={importFromDrive} />
                    ) : source === "dropbox" ? (
                      <DropboxSource onAccountChange={setDriveAccount} onImport={importFromDrive} />
                    ) : (
                      <OneDriveSource key={driveLink ?? "microsoft"} initialLink={driveLink ?? undefined} onAccountChange={setDriveAccount} onImport={importFromDrive} />
                    )}
                  </>
                ) : source && DRIVE_SOURCES[source] ? (
                  <HubButton variant="outline" className="self-start" onClick={() => setDrivePanelOpen(true)}>
                    ＋ Add more from {SOURCE_LABEL[source]}
                  </HubButton>
                ) : source === "huggingface" && hfPanelOpen ? (
                  <>
                    <SourcePills source={source} onChoose={chooseSource} />
                    <HuggingFaceSource
                      initialRepo={initialHfRepo}
                      onUserChange={setHfUser}
                      onImport={async (input) => {
                        const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
                        const size = input.files.reduce((s, f) => s + f.size, 0);
                        setHfPanelOpen(false);
                        setUploadRows((prev) => [...prev, { key, name: input.datasetName, size, kind: input.files.length > 1 && input.mode === "import" ? "folder" : "file", status: "uploading" }]);
                        let jobId: string | undefined;
                        const result = await addHuggingFaceDataset(input, (id) => {
                          jobId = id;
                          updateRow(key, { jobId: id });
                        });
                        if (result) {
                          updateRow(key, { status: "done", datasetId: result.datasetId });
                          setCreatedDatasets((prev) => [...prev, { id: result.datasetId, name: input.datasetName }]);
                        } else {
                          updateRow(key, jobEnded(jobId, "The Hugging Face import failed. The Jobs screen has the details."));
                        }
                      }}
                    />
                  </>
                ) : source === "huggingface" ? (
                  <HubButton variant="outline" className="self-start" onClick={() => setHfPanelOpen(true)}>
                    ＋ Add another Hugging Face dataset
                  </HubButton>
                ) : source === "cloud" && cloudPanelOpen ? (
                  <>
                    <SourcePills source={source} onChoose={chooseSource} />
                    <CloudBucketSource
                      key={cloudLink ?? "cloud"}
                      initialLink={cloudLink ?? undefined}
                      onConnectionChange={setCloudBucket}
                      onImport={async (input) => {
                        // One small CSV/TSV gets the parse options step a dropped file gets: it is fetched now (the step's button shows it working), then reviewed, then imported.
                        if (wantsParseStep(input)) {
                          const { file, bucketRef } = await downloadForReview(input);
                          setCloudPanelOpen(false);
                          await handleAddSingleFile(file, undefined, true, undefined, undefined, undefined, bucketRef);
                          return;
                        }
                        const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
                        const size = input.objects.reduce((s, o) => s + o.size, 0);
                        setCloudPanelOpen(false);
                        setUploadRows((prev) => [...prev, { key, name: input.datasetName, size, kind: input.objects.length > 1 ? "folder" : "file", status: "uploading" }]);
                        let jobId: string | undefined;
                        const result = await addBucketDataset(input, (id) => {
                          jobId = id;
                          updateRow(key, { jobId: id });
                        });
                        if (result) {
                          updateRow(key, { status: "done", datasetId: result.datasetId });
                          setCreatedDatasets((prev) => [...prev, { id: result.datasetId, name: input.datasetName }]);
                        } else {
                          updateRow(key, jobEnded(jobId, "The cloud bucket download failed. The Jobs screen has the details."));
                        }
                      }}
                    />
                  </>
                ) : source === "cloud" ? (
                  <HubButton variant="outline" className="self-start" onClick={() => setCloudPanelOpen(true)}>
                    ＋ Add more from a cloud bucket
                  </HubButton>
                ) : source === "kaggle" && kagglePanelOpen ? (
                  <>
                    <SourcePills source={source} onChoose={chooseSource} />
                    <KaggleSource
                      onUsernameChange={setKaggleUser}
                      onAttach={async ({ file, ref, release }) => {
                        setKagglePanelOpen(false);
                        await handleAddSingleFile(file, undefined, false, ref, undefined, release);
                      }}
                    />
                  </>
                ) : source === "kaggle" ? (
                  <HubButton variant="outline" className="self-start" onClick={() => setKagglePanelOpen(true)}>
                    ＋ Attach another Kaggle dataset
                  </HubButton>
                ) : source === "url" ? (
                  <Panel className="flex flex-col gap-2.5 p-4">
                    <FieldLabel>file url</FieldLabel>
                    <div className="flex gap-2">
                      <input
                        autoFocus
                        type="url"
                        value={urlInput}
                        onChange={(e) => {
                          setUrlInput(e.target.value);
                          setUrlError(null);
                        }}
                        onKeyDown={(e) => e.key === "Enter" && !urlBusy && void fetchUrl()}
                        placeholder="https://raw.githubusercontent.com/…/dataset.csv"
                        className={hubInputClass}
                      />
                      <HubButton variant="gradient" busy={urlBusy} disabled={urlBusy || !urlInput.trim()} onClick={() => void fetchUrl()} className="px-4">
                        Fetch
                      </HubButton>
                      {urlBusy && (
                        <HubButton variant="outline" onClick={() => urlAbort.current?.abort()} className="px-4">
                          Cancel
                        </HubButton>
                      )}
                    </div>
                    {bucketAddress(urlInput) && (
                      <Callout
                        tone="accent"
                        icon="⌗"
                        actions={
                          <HubButton
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setCloudLink(urlInput.trim());
                              void chooseSource("cloud");
                            }}
                          >
                            Open as a cloud bucket →
                          </HubButton>
                        }
                      >
                        This is an address in {bucketAddress(urlInput)!.store}. As a cloud bucket it can be read with a key, browsed, and taken a whole folder at a time.
                      </Callout>
                    )}
                    {driveUrl && (
                      <Callout
                        tone="accent"
                        icon="⌗"
                        actions={
                          driveUrl.kind !== "unsupported" ? (
                            <HubButton
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setDriveLink(urlInput.trim());
                                void chooseSource(DRIVE_SOURCE_ID[driveUrl.provider]);
                              }}
                            >
                              Open in {PROVIDER_NAME[driveUrl.provider]} →
                            </HubButton>
                          ) : undefined
                        }
                      >
                        {driveUrl.kind === "unsupported" ? driveUrl.reason : `This is a ${PROVIDER_NAME[driveUrl.provider]} link. A browser can't download it directly; open it in the ${PROVIDER_NAME[driveUrl.provider]} source.`}
                      </Callout>
                    )}
                    {urlBusy && urlProgress && <ImportProgressLine bytes={{ ...urlProgress, label: "Downloading" }} />}
                    <ImportPaceControls compact />
                    {urlError ? <Callout tone="danger">{urlError}</Callout> : <span className="text-[11.5px] text-muted-foreground">The browser downloads the file directly, so the host must allow cross-origin requests.</span>}
                  </Panel>
                ) : source === "samples" ? (
                  <SampleDatasets onImport={async (sampleId: SampleId) => {
                    if (sampleId === "iris" || sampleId === "titanic") await handleAddSingleFile(await fetchPublicSampleCsv(sampleId));
                    else if (sampleId === "retail") for (const file of buildRetailSample()) await handleAddSingleFile(file);
                    else {
                      const sample = await buildCocoShapesSample();
                      const result = await addFolderDataset(sample.datasetName, sample.files);
                      if (!result) throw new Error("The sample import failed. See Jobs for details.");
                      setCreatedDatasets(prev => [...prev, { id: result.datasetId, name: sample.datasetName }]);
                    }
                  }} />
                ) : source === "stream" ? (
                  <LiveDevicePanel registerBeforeLeave={registerBeforeLeave} onSaved={(id, name) => setCreatedDatasets(prev => prev.some(dataset => dataset.id === id) ? prev : [...prev, { id, name }])} />
                ) : source === "connector" ? (
                  <CustomConnector onCreate={(file) => void handleAddSingleFile(file, undefined, false)} />
                ) : source === "web" ? (
                  <WebByExample onCreate={(file) => void handleAddSingleFile(file, undefined, false)} />
                ) : source === "generate" ? (
                  <GenerateTable onCreate={(file) => void handleAddSingleFile(file, undefined, false)} />
                ) : source === "paste" ? (
                  <Panel className="flex flex-col gap-2.5 p-4">
                    <div className="flex items-center gap-2">
                      <FieldLabel>table name</FieldLabel>
                      <input value={pasteName} onChange={(e) => setPasteName(e.target.value)} placeholder="pasted-table" className={cn(hubSelectClass, "w-48 py-1 text-xs")} />
                      <Spacer />
                      <span className="text-[11.5px] text-muted-foreground">comma- or tab-separated, first row as header</span>
                    </div>
                    <textarea
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                      placeholder={"id,name,score\n1,ada,0.93\n2,grace,0.88"}
                      rows={7}
                      className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary/60"
                    />
                    <HubButton variant="gradient" className="self-end" disabled={!pasteText.trim()} onClick={addPastedTable}>
                      Add as table
                    </HubButton>
                  </Panel>
                ) : (
                  <div className="flex flex-col items-center gap-1.5 rounded-[14px] border border-dashed border-primary/35 bg-gradient-to-b from-primary/[0.05] to-primary/[0.02] p-[30px] text-center">
                    <span className="text-[15px] font-semibold">
                      Drop {uploadRows.length > 0 ? "more " : ""}files or folders <span className="font-normal text-muted-foreground">or</span>{" "}
                      <button type="button" onClick={() => void browseFiles()} className="border-b border-primary/50 text-primary">
                        browse files
                      </button>{" "}
                      <span className="font-normal text-muted-foreground">/</span>{" "}
                      <button type="button" onClick={() => folderInputRef.current?.click()} className="border-b border-primary/50 text-primary">
                        a folder
                      </button>
                    </span>
                    <span className="text-xs text-muted-foreground">zip / tar auto-extracted · a dropped folder keeps its structure as one dataset</span>
                  </div>
                )}

                {uploadRows.length > 0 && (
                  <div className="overflow-hidden rounded-[13px] border border-border bg-card/55">
                    {uploadRows.map((row) => (
                      <div key={row.key} className="flex items-center gap-3.5 border-b border-border/55 px-[18px] py-[13px] last:border-b-0">
                        <TypeBadge label={fileBadge(row)} size={34} />
                        <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
                          <span className="flex items-baseline gap-2.5">
                            <span className="truncate font-mono text-[13.5px] font-semibold">{row.name}</span>
                            <span className="shrink-0 text-[11.5px] text-muted-foreground">
                              {formatBytes(row.size)}
                              {row.kind === "folder" && folderIngestPaths ? ` · ${folderIngestPaths.length.toLocaleString()} files` : ""}
                              {row.kaggleRef ? ` · kaggle ${row.kaggleRef.ownerSlug}/${row.kaggleRef.datasetSlug}` : ""}
                            </span>
                          </span>
                          {row.status === "uploading" && <ImportProgressLine jobId={row.jobId} />}
                          {row.status === "cancelled" && <span className="text-[11.5px] text-muted-foreground">Cancelled before it finished.</span>}
                          {row.status === "error" && row.errorMessage && <span className="text-[11.5px] text-hub-danger">{row.errorMessage}</span>}
                          {row.status === "error" && row.reauth && <DriveSignInAgain reauth={row.reauth} label="Sign in again & retry" onSignedIn={() => retryDriveRow(row)} />}
                        </span>
                        <span
                          className={cn(
                            "shrink-0 font-mono text-[11.5px]",
                            (row.status === "done" || row.status === "linked") && "text-hub-success",
                            row.status === "error" && "text-hub-danger",
                            (row.status === "duplicate" || row.status === "needs-password") && "text-hub-warn",
                            row.status === "pending-options" && "text-primary",
                            (row.status === "checking" || row.status === "uploading") && "text-foreground/85",
                          )}
                        >
                          {row.status === "checking" && "checking…"}
                          {row.status === "uploading" && "importing…"}
                          {row.status === "done" && "done ✓"}
                          {row.status === "linked" && "linked ✓"}
                          {row.status === "error" && "failed"}
                          {row.status === "cancelled" && "cancelled"}
                          {row.status === "duplicate" && "duplicate"}
                          {row.status === "needs-password" && "password needed ↓"}
                          {row.status === "pending-options" && "review options ↓"}
                        </span>
                        {row.status === "uploading" && (
                          <HubButton size="sm" variant="outline" aria-label={`Cancel importing ${row.name}`} onClick={() => cancelImport(row.key, row.jobId)}>
                            Cancel
                          </HubButton>
                        )}
                        {(row.status === "error" || row.status === "duplicate" || row.status === "cancelled") && (
                          <button type="button" onClick={() => setUploadRows((prev) => prev.filter((r) => r.key !== row.key))} title="Dismiss" className="shrink-0 text-xs text-muted-foreground/60 hover:text-foreground">
                            ✕
                          </button>
                        )}
                      </div>
                    ))}
                    {uploadingCount > 0 && <ImportPaceControls className="border-t border-border/55 px-[18px] py-2.5" />}
                    {topDetection && (
                      <div className="flex items-center gap-[9px] bg-primary/[0.05] px-[18px] py-[11px]">
                        <span className="text-[13px] text-primary">◈</span>
                        <span className="text-[12.5px] text-foreground/85">
                          Looks like <span className="font-semibold text-primary">{topDetection.templateName}</span>: {topDetection.reason}. The structure step opens pre-configured.
                        </span>
                      </div>
                    )}
                    {uploadRows
                      .filter((r) => r.status === "needs-password")
                      .map((row) => (
                        <WorkbookPasswordRow key={`pw-${row.key}`} name={row.name} onUnlock={(password) => unlockWorkbook(row, password)} onDismiss={() => setUploadRows((prev) => prev.filter((r) => r.key !== row.key))} />
                      ))}
                    {uploadRows
                      .filter((r) => r.status === "duplicate" && r.duplicateOf)
                      .map((row) => (
                        <div key={`dup-${row.key}`} className="flex items-center gap-[9px] border-t border-border/55 px-[18px] py-[11px]">
                          <span className="text-[13px] text-hub-warn">◦</span>
                          <span className="min-w-0 text-[12.5px] text-foreground/75">
                            <span className="font-mono text-[11.5px] text-foreground/90">{row.name}</span> already exists in{" "}
                            <span className="font-semibold text-foreground/90">
                              {row.duplicateOf!.datasetName} v{row.duplicateOf!.versionNumber}
                            </span>{" "}
                            (same hash)
                          </span>
                          <Spacer />
                          <HubButton variant="text" size="sm" onClick={() => void handleLinkIt(row)}>
                            Link it
                          </HubButton>
                          <HubButton
                            variant="text"
                            size="sm"
                            className="text-muted-foreground"
                            onClick={() => void importWithOptions(row, isDelimitedExt(row.name) ? currentParseOverrides : undefined)}
                          >
                            Keep copy
                          </HubButton>
                        </div>
                      ))}
                  </div>
                )}

                {showParsePanel && soleFileRow && (
                  <div className="flex flex-col gap-3.5">
                    <div className="flex flex-wrap items-baseline gap-3">
                      <SectionLabel>Parse options</SectionLabel>
                      <span className="font-mono text-xs text-muted-foreground">{soleFileRow.name}</span>
                      <Spacer />
                      <span className="text-[11.5px] text-muted-foreground">{soleFileRow.status === "pending-options" ? "detected, override freely before importing" : "these settings were used for the import"}</span>
                      <HubButton variant="outline" size="sm" onClick={resetToDetected} disabled={soleFileRow.status !== "pending-options"}>
                        Reset to detected
                      </HubButton>
                    </div>
                    {patternError && <Callout tone="danger">{patternError}</Callout>}
                    {streamingDelimited && <Callout tone="neutral">Files over 2 MB use streaming: UTF-8, the first row as headers, double quotes and inferred types. You can change the delimiter.</Callout>}
                    <fieldset disabled={soleFileRow.status !== "pending-options"} className="flex flex-wrap items-end gap-[22px] rounded-xl border border-border bg-card/55 px-4 py-3.5 disabled:opacity-70">
                      <div className="flex flex-col gap-1.5">
                        <FieldLabel>delimiter</FieldLabel>
                        <div className="flex gap-0.5 rounded-lg border border-border p-0.5">
                          {DELIMITERS.map((d) => (
                            <button
                              key={d.label}
                              type="button"
                              onClick={() => {
                                setParseDelimiter(d.value);
                                setCustomDelimiterOpen(false);
                              }}
                              className={cn("rounded-md px-[11px] py-[3px] font-mono text-[11.5px]", parseDelimiter === d.value && !customDelimiterOpen ? "bg-primary font-semibold text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
                            >
                              {d.label}
                              {detectedDelimiter === d.value && " ✓"}
                            </button>
                          ))}
                          {customDelimiterOpen ? (
                            <input autoFocus maxLength={1} value={parseDelimiter} onChange={(e) => e.target.value && setParseDelimiter(e.target.value)} className="w-9 rounded-md bg-primary/15 text-center font-mono text-[11.5px] outline-none" />
                          ) : (
                            <button type="button" onClick={() => setCustomDelimiterOpen(true)} className="rounded-md px-[11px] py-[3px] font-mono text-[11.5px] text-muted-foreground hover:text-foreground">
                              custom
                            </button>
                          )}
                        </div>
                      </div>
                      <label className="flex flex-col gap-1.5">
                        <FieldLabel>or split on a pattern</FieldLabel>
                        <input
                          disabled={streamingDelimited}
                          value={parsePattern}
                          onChange={(e) => setParsePattern(e.target.value)}
                          placeholder={"\\s{2,}  or  \\s+-\\s+"}
                          title="A regular expression: every line is cut wherever it matches, in place of the delimiter"
                          spellCheck={false}
                          className={cn(hubSelectClass, "w-40 px-3 py-[5px] font-mono text-[11.5px]")}
                        />
                      </label>
                      <label className="flex flex-col gap-1.5">
                        <FieldLabel>quote</FieldLabel>
                        <select disabled={streamingDelimited} value={currentParseOverrides.quoteChar ?? ""} onChange={(e) => setParseQuoteChar(e.target.value === "" ? null : e.target.value)} className={cn(hubSelectClass, "px-3 py-[5px] text-[11.5px]")}>
                          <option value={'"'}>&quot;</option>
                          <option value="'">&apos;</option>
                          <option value="">none</option>
                        </select>
                      </label>
                      <label className="flex flex-col gap-1.5">
                        <FieldLabel>encoding</FieldLabel>
                        <select disabled={streamingDelimited} value={currentParseOverrides.encoding} onChange={(e) => setParseEncoding(e.target.value)} className={cn(hubSelectClass, "px-3 py-[5px] text-[11.5px]")}>
                          {ENCODING_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-col gap-1.5">
                        <FieldLabel>header row</FieldLabel>
                        <select disabled={streamingDelimited} value={currentParseOverrides.hasHeaderRow ? "1" : "0"} onChange={(e) => setParseHasHeaderRow(e.target.value === "1")} className={cn(hubSelectClass, "px-3 py-[5px] text-[11.5px]")}>
                          <option value="1">row 1</option>
                          <option value="0">none</option>
                        </select>
                      </label>
                      <div className="flex flex-col gap-1.5">
                        <FieldLabel>infer types</FieldLabel>
                        <span className="flex items-center gap-2 py-[5px]">
                          <Toggle disabled={streamingDelimited} checked={currentParseOverrides.inferTypes} onChange={setParseInferTypes} label="Infer column types" />
                          <span className="text-[11.5px] text-muted-foreground">{currentParseOverrides.inferTypes ? "on" : "off"}</span>
                        </span>
                      </div>
                    </fieldset>

                    {preview && (
                      <>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <SectionLabel>Live preview</SectionLabel>
                          <span className="text-[11.5px] text-muted-foreground">updates as options change · first {preview.rows.length} rows</span>
                          <Spacer />
                          {preview.rowErrors.length > 0 && (
                            <button type="button" onClick={() => setShowOnlyErrors((v) => !v)} className="flex items-center gap-1.5 text-[11.5px] text-hub-danger">
                              <span className="h-1.5 w-1.5 rounded-full bg-hub-danger" />
                              {preview.rowErrors.length} row{preview.rowErrors.length === 1 ? "" : "s"} can&apos;t parse:{" "}
                              <span className="border-b border-hub-danger/50">{showOnlyErrors ? "show all rows" : "show only errors"}</span>
                            </button>
                          )}
                        </div>
                        <div className="overflow-x-auto rounded-xl border border-border bg-card/55">
                          <div style={{ gridTemplateColumns: `70px repeat(${Math.max(preview.headers.length, 1)}, minmax(96px, 1fr))` }} className="grid min-w-full border-b border-border">
                            <span className="px-3 py-[7px] font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground/70">row</span>
                            {preview.headers.map((h, ci) => (
                              <span key={ci} className="flex min-w-0 flex-col gap-px border-l border-border/55 px-3 py-[7px]">
                                <span className="truncate font-mono text-[11px] font-semibold">{h}</span>
                                <span className="font-mono text-[9.5px] text-primary">
                                  {inferPreviewType(
                                    preview.rows.filter((_, ri) => !preview.rowErrors.some((e) => e.rowIndex === ri)).map((r) => r[ci] ?? ""),
                                    currentParseOverrides.inferTypes,
                                  )}
                                </span>
                              </span>
                            ))}
                          </div>
                          {preview.rows.map((row, ri) => {
                            const error = preview.rowErrors.find((e) => e.rowIndex === ri);
                            if (showOnlyErrors && !error) return null;
                            const cells = preview.headers.map((_, ci) => (ci === preview.headers.length - 1 && row.length > preview.headers.length ? row.slice(ci).join(` ${parseDelimiter === "\t" ? "⇥" : parseDelimiter} `) : row[ci]));
                            return (
                              <div key={ri} style={{ gridTemplateColumns: `70px repeat(${Math.max(preview.headers.length, 1)}, minmax(96px, 1fr))` }} className={cn("grid min-w-full border-b border-border/45 last:border-b-0", error && "bg-hub-danger/[0.08]")}>
                                <span className="px-3 py-[5px] font-mono text-[11px] text-muted-foreground/70">{ri + (parseHasHeaderRow ? 2 : 1)}</span>
                                {cells.map((cell, ci) => (
                                  <span key={ci} className={cn("truncate border-l border-border/45 px-3 py-[5px] font-mono text-[11.5px]", error ? "text-hub-danger" : ci === 0 ? "text-foreground/90" : "text-foreground/70")}>
                                    {cell === undefined ? "-" : String(cell)}
                                  </span>
                                ))}
                              </div>
                            );
                          })}
                          {preview.rowErrors[0] && (
                            <div className="flex items-center gap-[9px] bg-hub-danger/[0.07] px-3.5 py-[9px]">
                              <span className="text-xs text-hub-danger">!</span>
                              <span className="text-xs text-foreground/85">
                                <span className="font-mono text-[11px] font-semibold">row {preview.rowErrors[0].rowIndex + (parseHasHeaderRow ? 2 : 1)}</span>: {preview.rowErrors[0].actualColumns} columns, expected {preview.rowErrors[0].expectedColumns} · usually the delimiter or an unescaped quote
                              </span>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </>
            )}

            {step === 3 && (
              <>
                <div className="flex flex-col gap-2">
                  <h2 className="font-display text-[26px] font-semibold tracking-[-0.01em]">Structure</h2>
                  <span className="text-[13px] text-muted-foreground">Give the folder&apos;s files roles, images, labels, splits, so training can read it.</span>
                </div>
                {topDetection ? (
                  <Panel tone="accent" className="flex flex-col gap-3 p-4">
                    <span className="flex items-baseline gap-2.5">
                      <span className="font-display text-lg font-semibold">{topDetection.templateName}</span>
                      <span className="font-mono text-[11px] text-primary">{Math.round(topDetection.confidence * 100)}% confidence</span>
                    </span>
                    <span className="text-[12.5px] text-muted-foreground">{topDetection.reason}</span>
                    <div className="flex flex-col gap-1.5">
                      {topDetection.suggestedRules.map((rule, i) => (
                        <span key={i} className="flex items-center gap-2.5 font-mono text-xs">
                          <span className="w-24 shrink-0 truncate text-primary">{rule.role}</span>
                          <span className="truncate text-foreground/80">{rule.pattern}</span>
                        </span>
                      ))}
                    </div>
                  </Panel>
                ) : (
                  <Panel className="p-4 text-[12.5px] text-muted-foreground">No known layout (COCO, YOLO, ImageFolder, VOC…) was recognized, map roles by hand in the structure manager.</Panel>
                )}
                {!folderDatasetId && <Callout tone="neutral">The folder is still importing. The structure manager opens once it lands.</Callout>}
              </>
            )}

            {step === 4 && (
              <>
                <div className="flex flex-col gap-2">
                  <h2 className="font-display text-[26px] font-semibold tracking-[-0.01em]">Confirm</h2>
                  <span className="text-[13px] text-muted-foreground">Everything is already imported, rename, file it into a collection, and pick where to use it.</span>
                </div>
                {createdDatasets.length === 0 ? (
                  <Panel className="p-4 text-[12.5px] text-muted-foreground">{uploadingCount > 0 ? "Still importing, datasets appear here as they land." : "Nothing was imported in this session."}</Panel>
                ) : (
                  <div className="overflow-hidden rounded-[13px] border border-border bg-card/55">
                    {createdDatasets.map((d) => (
                      <div key={d.id} className="flex items-center gap-3.5 border-b border-border/55 px-[18px] py-3 last:border-b-0">
                        <TypeBadge label={fileBadge({ name: d.name, kind: d.id === folderDatasetId ? "folder" : "file" })} size={30} />
                        <input
                          defaultValue={d.name}
                          onBlur={(e) => {
                            const next = e.target.value.trim();
                            if (next && next !== d.name) void useDatasetStore.getState().renameDataset(d.id, next);
                          }}
                          className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-1 font-mono text-[13.5px] font-semibold outline-none hover:border-border focus:border-primary/50"
                          aria-label="Dataset name"
                        />
                        <HubButton variant="text" size="sm" onClick={() => onOpenDataset(d.id)}>
                          Open →
                        </HubButton>
                      </div>
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-4">
                  <div className="flex flex-col gap-1.5">
                    <FieldLabel>collection</FieldLabel>
                    <div className="flex gap-2">
                      <input list="add-data-collections" value={collectionInput} onChange={(e) => setCollectionInput(e.target.value)} placeholder="e.g. vision/detection" className={cn(hubInputClass, "py-1.5")} />
                      <HubButton
                        variant="ghost"
                        disabled={!collectionInput.trim() || createdDatasets.length === 0}
                        onClick={() => {
                          const name = collectionInput.trim();
                          void useDatasetStore
                            .getState()
                            .addDatasetsToCollection(createdDatasets.map((d) => d.id), name)
                            .then(() => setAddedToCollection(name));
                        }}
                      >
                        {addedToCollection && addedToCollection === collectionInput.trim() ? "Added ✓" : "Add"}
                      </HubButton>
                    </div>
                    <datalist id="add-data-collections">
                      {existingCollections
                        .split("\n")
                        .filter(Boolean)
                        .map((name) => (
                          <option key={name} value={name} />
                        ))}
                    </datalist>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <FieldLabel>visibility</FieldLabel>
                    <div className="flex flex-wrap gap-1.5">
                      <Pill active>private · this browser profile</Pill>
                      <Pill disabled title="Sharing datasets isn't available yet">
                        shared
                      </Pill>
                    </div>
                  </div>
                </div>
                {onNavigateToView && createdDatasets.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <FieldLabel>use it in</FieldLabel>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          ["dashboard", "Dashboard"],
                          ["prepflow", "PrepFlow"],
                          ["model", "Model Builder"],
                        ] as const
                      ).map(([view, label]) => (
                        <HubButton
                          key={view}
                          variant="ghost"
                          onClick={() => {
                            onNavigateToView(view);
                            onClose();
                          }}
                        >
                          {label} →
                        </HubButton>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </DropZone>

      <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border/70 px-4 py-4 sm:px-11">
        <span className="w-full min-w-0 truncate font-mono text-[11.5px] text-muted-foreground sm:w-auto">{footerSummary}</span>
        <Spacer />
        {step > 1 && (
          <HubButton variant="outline" size="lg" onClick={goBack}>
            Back
          </HubButton>
        )}
        {step === 1 && (
          <HubButton variant="outline" size="lg" onClick={onClose}>
            Cancel
          </HubButton>
        )}
        {step === 3 && (
          <HubButton variant="ghost" size="lg" onClick={() => setStep(4)}>
            Skip for now
          </HubButton>
        )}
        {primaryAction && (
          <HubButton variant="gradient" size="lg" disabled={primaryAction.disabled} onClick={runPrimaryAction} className="px-5 shadow-[0_8px_24px_hsl(var(--primary)/0.35)]">
            {primaryAction.label}
          </HubButton>
        )}
      </div>
    </HubScreen>
  );
}

function SourcePills({ source, onChoose }: { source: AddDataSource | null; onChoose: (id: (typeof SOURCES)[number]["id"]) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {SOURCES.map((s) => (
        <Pill key={s.id} active={s.id === source} disabled={!!sourceDisabled(s)} title={sourceDisabled(s)} onClick={() => onChoose(s.id)}>
          {s.label}
        </Pill>
      ))}
    </div>
  );
}
