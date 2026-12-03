// Save Files: writes what a pipeline produced into a folder inside the project's folder on disk — a dataset (as
// stored, or as CSV), the files of an export, a trained model, or an evaluation's metrics. This is a step that
// leaves DLWAY, so it is honest about what happened: it needs the project folder connected and permitted, it
// writes only under the folder it was given (never "..", never .git or .dlway), it never overwrites unless told
// to, and it reports a file as saved only after reading its size back from disk.

import { getAsset } from "@/lib/project-store";
import { effectiveLabelOf, masksOf } from "@/lib/governance/assets";
import { recordActivity } from "@/lib/governance/activity";
import { applyMasks } from "@/lib/governance/masking";
import { labelSidecar } from "@/lib/export/formats";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { getBlobByHash } from "@/lib/dataHub/storage/opfs";
import { isPartitionManifestAsset } from "@/lib/dataHub/partitions/manifest";
import { combinePartitions } from "@/lib/dataHub/partitions/read";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { browserModelPath, readBrowserModelArtifact } from "@/lib/ml/browserModels";
import { toCsvText } from "@/lib/ml/csvText";
import { csvParse, type CsvWriteOptions } from "@/lib/export/csv";
import { partitionTable, parsePartition, pathPiece, splitByValue, writeTable, TABLE_FORMATS, type ExcelOptions, type TableFormat } from "@/lib/export/formats";
import type { PrintSetup } from "@/lib/export/printTable";
import { addSheet, fillTemplate, type SheetMode } from "@/lib/export/xlsx";
import { fillDocument } from "@/lib/export/docTemplate";
import { describeBundle, readBundleFile } from "@/lib/ml/exportBundles";
import { loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { parseFolderPath, numberedName, safeFileName } from "../portability/folderPath";
import { accessProjectFolder, describeFolderError, readBytesFrom, writeFileInto, type FileData, type WrittenFile } from "../portability/projectFolder";
import { saveFilesAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export interface SaveFilesAdapterConfig {
  projectId: string;
  /** A folder inside the project folder, such as "exports/weekly". */
  folder: string;
  /** A file that already exists is kept (the new one gets a number), replaced, the reason to stop, or added to (rows of a CSV or JSON lines file, a sheet or the rows of a sheet of a workbook). */
  onExisting: "rename" | "replace" | "fail" | "append";
  /** A connected dataset is written as it is stored, or converted to one of the table formats. */
  dataFormat: "original" | TableFormat | "docx" | "pptx";
  /** Word and PowerPoint: a template in the project folder with {{placeholders}}, and their values; the rows of the table fill the rows marked {{row.column}}. */
  document?: { template: string; values?: Record<string, string | number | boolean | null> };
  csv?: CsvWriteOptions;
  /** PDF: how the table is printed. */
  print?: Omit<PrintSetup, "area" | "now" | "info" | "label" | "title" | "margins">;
  excel?: ExcelOptions & { template?: string; sheetMode?: SheetMode; cells?: Record<string, string | number | boolean | null> };
  /** Hive-style folders below the chosen one: columns, or "date_column:year|quarter|month|day". */
  partitionBy?: string[];
  /** One file for each value of this column, named after it. */
  fileNameFrom?: string;
  /** A sensitivity label put in the files that can hold one. */
  label?: string;
  /** The files are made for this role: the columns a masking rule hides from it are masked in them. Leave out for the owner's view, whole. */
  maskFor?: string;
  /** With a file for each value: a list of the files with who each is for, written beside them as distribution.csv, for whatever sends them (this step sends nothing). */
  manifest?: { recipients?: Record<string, string> };
}

export const DEFAULT_SAVE_FILES_CONFIG = { folder: "pipeline-output", onExisting: "rename", dataFormat: "original" } as const;

export interface Item {
  /** Folders below the chosen one, "/"-separated ("" for none). */
  subfolder?: string;
  name: string;
  data: FileData;
  /** When the file is there already and the step is set to append: the file to write, made from the one that is there. */
  combine?: (existing: Uint8Array | null) => FileData;
  /** The text of a file to write beside this one, for a sensitivity label that this kind of file cannot hold. */
  sidecar?: string;
  /** The value of the column this file is for, and how many rows it holds. */
  meta?: { value: string; rows: number };
}

type Built = { ok: true; items: Item[] } | { ok: false; message: string };

const fail = (reason: string, diagnostics: string[] = []): ExecuteResult => ({ ok: false, outputs: {}, diagnostics, reason });

async function datasetItem(ctx: ExecuteContext<SaveItemsConfig>, ref: ArtifactReference): Promise<Built> {
  const { config } = ctx;
  if (!ref.assetId || !ref.versionId) return { ok: false, message: 'The "data" input isn\'t a saved dataset version.' };
  const resolved = await resolveDatasetVersion(config.projectId, ref.assetId, { policy: "pinned", versionId: ref.versionId });
  if (!resolved.ok) return { ok: false, message: `The "data" input: ${resolved.message}` };
  const { version } = resolved;
  const file = version.primaryAssetPath ? await useDatasetStore.getState().getAsset(version.treeId, version.primaryAssetPath) : undefined;
  if (!file) return { ok: false, message: `The "data" input has no file to save.` };
  const datasetName = getAsset(ref.assetId, config.projectId)?.name ?? "dataset";
  const stem = safeFileName(`${datasetName.replace(/\.[a-z0-9]{1,8}$/i, "")}-v${version.versionNumber}`);

  // Saved as it is stored unless another format was asked for, or CSV with options (or in pieces), and it isn't CSV already.
  const plainCsv = config.dataFormat === "csv" && !config.csv && !config.partitionBy?.length && !config.fileNameFrom && !config.label && config.onExisting !== "append";
  if (config.dataFormat === "original" || (file.formatId === "csv" && plainCsv)) {
    if (file.remote) return { ok: false, message: "This dataset is read in place from a remote source, so there is no file to save." };
    // A table kept as partitions is saved as one Parquet file: the engine writes the partitions out together (the manifest alone would be no table).
    if (isPartitionManifestAsset(file)) {
      const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
      if (!engine) return { ok: false, message: "This table is kept in partitions; saving it as one file needs the query engine, which isn't available." };
      try {
        const whole = await combinePartitions(config.projectId, file, engine);
        const stored = config.label ?? effectiveLabelOf(config.projectId, ref.assetId);
        return { ok: true, items: [{ name: `${stem}.parquet`, data: whole, ...(stored ? { sidecar: labelSidecar(stored) } : {}) }] };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
    const blobRef = file.blob ?? file.parquet;
    const blob = blobRef ? await getBlobByHash(config.projectId, blobRef.hash) : null;
    if (!blob) return { ok: false, message: "The dataset's file is missing from this browser's storage." };
    const extension = /\.[a-z0-9]{1,8}$/i.exec(file.name)?.[0] ?? (file.formatId === "csv" ? ".csv" : "");
    // a file saved as it is stored has no place for a label: the label goes beside it
    const stored = config.label ?? effectiveLabelOf(config.projectId, ref.assetId);
    return { ok: true, items: [{ name: `${stem}${extension}`, data: blob, ...(stored ? { sidecar: labelSidecar(stored) } : {}) }] };
  }

  const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
  if (!engine) return { ok: false, message: "Converting the dataset needs the query engine, which isn't available." };
  const loaded = await loadVersionFrame({ projectId: config.projectId, ref, engine, tableName: `pipe-save-${ctx.runId}-${ctx.nodeId}`, label: 'The "data" input' });
  if (!loaded.ok) return { ok: false, message: loaded.message };
  const { df: whole } = loaded;
  // made for a role: what its masking rules hide from it is masked in the file
  const masks = config.maskFor ? masksOf(ref.assetId ?? "", config.projectId) : [];
  const df = masks.length > 0 ? applyMasks(whole, masks, config.maskFor ?? null).df : whole;
  if (config.dataFormat === "docx" || config.dataFormat === "pptx") {
    const parsed = config.document?.template ? parseFolderPath(config.document.template) : null;
    if (!parsed || !parsed.ok || parsed.segments.length === 0) return { ok: false, message: "Give the template: a .docx or .pptx file in the project folder." };
    const access = await accessProjectFolder(config.projectId, { prompt: false });
    if (!access.ok) return { ok: false, message: access.reason };
    const bytes = await readBytesFrom(access.root, parsed.segments.slice(0, -1), parsed.segments[parsed.segments.length - 1]);
    if (!bytes) return { ok: false, message: `The template ${config.document!.template} is not in the project folder.` };
    try {
      const rows = Array.from({ length: Math.min(df.rowCount, 2000) }, (_, r) => Object.fromEntries(df.columns.map((c) => [c.name, c.values[r] ?? null])));
      const filled = fillDocument(bytes, { values: { ...config.document!.values, rows: df.rowCount }, rows });
      return { ok: true, items: [{ name: `${stem}.${config.dataFormat}`, data: filled.bytes }] };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }
  const format = config.dataFormat as TableFormat;
  const formatLabel = TABLE_FORMATS.find((f) => f.id === format)?.label ?? format;
  if (df.rowCount > ML_MAX_ROWS) return { ok: false, message: `The dataset has ${df.rowCount.toLocaleString()} rows; converting it to ${formatLabel} here is limited to ${ML_MAX_ROWS.toLocaleString()}. Save it as stored instead.` };
  // the label asked for, else the highest label of the dataset and of what it was made from
  const label = config.label ?? effectiveLabelOf(config.projectId, ref.assetId);
  // a plain CSV with no options is the same bytes it always was (with the label beside it, when there is one)
  if (format === "csv" && !config.csv && !config.partitionBy?.length && !config.fileNameFrom && config.onExisting !== "append") {
    const rows = Array.from({ length: df.rowCount }, (_, r) => df.columns.map((c) => c.values[r]));
    return { ok: true, items: [{ name: `${stem}.csv`, data: toCsvText(df.columns.map((c) => c.name), rows), ...(label ? { sidecar: labelSidecar(label) } : {}) }] };
  }
  const extension = TABLE_FORMATS.find((f) => f.id === format)!.extension;
  const properties = { title: datasetName, ...(label ? { keywords: `Sensitivity: ${label}`, category: label, subject: `Sensitivity: ${label}` } : {}) };
  const template = config.excel?.template && format === "xlsx" ? parseFolderPath(config.excel.template) : null;
  if (template && !template.ok) return { ok: false, message: `The template: ${template.message}` };
  let templateBytes: Uint8Array | null = null;
  if (template?.ok) {
    const access = await accessProjectFolder(config.projectId, { prompt: false });
    if (!access.ok) return { ok: false, message: access.reason };
    templateBytes = await readBytesFrom(access.root, template.segments.slice(0, -1), template.segments[template.segments.length - 1] ?? "");
    if (!templateBytes) return { ok: false, message: `The template ${config.excel!.template} is not in the project folder.` };
  }
  const build = async (part: typeof df, partName: string, subfolder?: string): Promise<Item> => {
    const options = { csv: config.csv, excel: config.excel, print: config.print, name: datasetName, properties, label };
    const columnsOf = part.columns.map((c) => c.name);
    const rowsOf = Array.from({ length: part.rowCount }, (_, r) => part.columns.map((c) => c.values[r] ?? null));
    const name = `${partName}${extension}`;
    // writing into a template keeps its look; adding to a workbook that is there keeps what is in it
    if (templateBytes) {
      const filled = fillTemplate(templateBytes, [{ sheet: config.excel?.sheetName ?? 1, cells: config.excel?.cells, table: { startCell: config.excel?.startCell ?? "A1", columns: columnsOf, rows: rowsOf } }]);
      return { subfolder, name, data: filled };
    }
    const written = await writeTable(part, format, options);
    const item: Item = { subfolder, name, data: written.bytes, ...(written.sidecar ? { sidecar: written.sidecar } : {}) };
    if (config.onExisting === "append") {
      if (format === "csv") {
        item.combine = (existing) => {
          if (!existing) return written.bytes;
          const there = csvParse(new TextDecoder().decode(existing), { delimiter: config.csv?.delimiter });
          const mine = csvParse(written.text ?? "", { delimiter: config.csv?.delimiter });
          if (config.csv?.header !== false && there[0]?.join("\u0001") !== mine[0]?.join("\u0001")) throw new Error(`The columns of ${name} that is there (${there[0]?.join(", ") ?? "none"}) are not the columns being added (${mine[0]?.join(", ")}).`);
          const text = written.text ?? "";
          const body = config.csv?.header === false ? text : text.slice(text.search(/\r?\n/) + (text.includes("\r\n") ? 2 : 1));
          const before = new TextDecoder("utf-8", { ignoreBOM: true }).decode(existing); // the byte-order mark of the file that is there stays
          return `${before}${before.endsWith("\n") || before === "" ? "" : config.csv?.lineEnding === "crlf" ? "\r\n" : "\n"}${body}`;
        };
      } else if (format === "ndjson") {
        item.combine = (existing) => {
          if (!existing) return written.bytes;
          const before = new TextDecoder().decode(existing);
          return `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${written.text ?? ""}`;
        };
      } else if (format === "xlsx") {
        item.combine = (existing) => (existing ? addSheet(existing, { name: config.excel?.sheetName ?? "Sheet1", columns: part.columns.map((c) => ({ name: c.name, type: c.type })), rows: rowsOf, startCell: config.excel?.startCell, freezeHeader: config.excel?.freezeHeader, autofilter: config.excel?.autofilter, autoSize: config.excel?.autoSize, title: config.excel?.title, headerFill: config.excel?.headerFill }, config.excel?.sheetMode ?? "add").bytes : written.bytes);
      } else throw new Error(`Adding to a file that is there works for CSV, JSON lines and Excel (.xlsx) files; ${formatLabel} cannot be added to.`);
    }
    return item;
  };
  try {
    const items: Item[] = [];
    if (config.partitionBy?.length) {
      const parts = partitionTable(df, config.partitionBy.map(parsePartition));
      for (const part of parts) items.push(await build(part.df, "part-0", part.folders.join("/")));
    } else if (config.fileNameFrom) {
      for (const part of splitByValue(df, config.fileNameFrom)) items.push({ ...(await build(part.df, safeFileName(`${stem}-${pathPiece(part.value || null)}`))), meta: { value: part.value, rows: part.df.rowCount } });
    } else {
      items.push(await build(df, stem));
    }
    return { ok: true, items };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

async function filesItems(projectId: string, ref: ArtifactReference): Promise<Built> {
  const asset = ref.assetId ? getAsset(ref.assetId, projectId) : null;
  const bundle = asset ? describeBundle(asset) : null;
  if (!bundle) return { ok: false, message: 'The "files" input isn\'t an export of files.' };
  const items: Item[] = [];
  for (const entry of bundle.files) {
    const file = await readBundleFile(projectId, entry);
    if (!file) return { ok: false, message: `${entry.name} is missing from this browser's storage.` };
    items.push({ subfolder: safeFileName(bundle.name), name: safeFileName(entry.name), data: file });
  }
  return { ok: true, items };
}

async function modelItem(projectId: string, ref: ArtifactReference): Promise<Built> {
  const asset = ref.assetId ? getAsset(ref.assetId, projectId) : null;
  if (!asset || asset.type !== "modelArtifact") return { ok: false, message: 'The "model" input isn\'t a trained model.' };
  const artifact = await readBrowserModelArtifact(projectId, browserModelPath(asset.id));
  if (!artifact) return { ok: false, message: `The model "${asset.name}" is missing from this browser's storage (a model saved to the project's models folder is already on disk).` };
  return { ok: true, items: [{ name: `${safeFileName(asset.name)}.dlway-model.json`, data: JSON.stringify(artifact) }] };
}

function metricsItem(projectId: string, ref: ArtifactReference): Built {
  const asset = ref.assetId ? getAsset(ref.assetId, projectId) : null;
  const metrics = asset?.metadata?.metrics;
  if (!asset || !metrics) return { ok: false, message: 'The "metrics" input has no metrics to save.' };
  const { partition, taskType, dataVersionId, modelAssetId } = asset.metadata;
  return { ok: true, items: [{ name: `${safeFileName(asset.name)}.metrics.json`, data: `${JSON.stringify({ name: asset.name, partition, taskType, dataVersionId, modelAssetId, metrics }, null, 2)}\n` }] };
}

/** What building the files to save needs of a step's settings: all of Save Files' but where they go. */
export type SaveItemsConfig = Omit<SaveFilesAdapterConfig, "folder">;

/** The files a step saves, made from what is connected to it: a dataset (as stored or converted), exported files, a model, metrics. Nothing is written yet; a problem is told before anything is. Used by every step that saves files, wherever to. */
export async function buildSaveItems(ctx: ExecuteContext<SaveItemsConfig>): Promise<{ ok: true; items: Item[] } | { ok: false; message: string }> {
  const { config } = ctx;
  const items: Item[] = [];
  const builders: [string, () => Promise<Built> | Built][] = [];
  if (ctx.inputs.data) builders.push(["data", () => datasetItem(ctx, ctx.inputs.data)]);
  if (ctx.inputs.files) builders.push(["files", () => filesItems(config.projectId, ctx.inputs.files)]);
  if (ctx.inputs.model) builders.push(["model", () => modelItem(config.projectId, ctx.inputs.model)]);
  if (ctx.inputs.metrics) builders.push(["metrics", () => metricsItem(config.projectId, ctx.inputs.metrics)]);
  if (builders.length === 0) return { ok: false, message: "Nothing is connected to save." };
  for (const [, build] of builders) {
    const built = await build();
    if (!built.ok) return built; // nothing has been written yet
    items.push(...built.items);
  }

  // Two things with the same name in one run would overwrite each other whatever the setting says.
  const taken = new Set<string>();
  for (const item of items) {
    let name = item.name;
    for (let n = 2; taken.has(`${item.subfolder ?? ""}/${name}`.toLowerCase()); n++) name = numberedName(item.name, n);
    item.name = name;
    taken.add(`${item.subfolder ?? ""}/${name}`.toLowerCase());
  }
  return { ok: true, items };
}

export const saveFilesAdapter: OperationAdapter<SaveFilesAdapterConfig> = {
  operationId: "files.saveToFolder",
  operationVersion: 1,
  owningModule: "files",
  inputPorts: [
    { name: "data", kind: "Dataset", required: false },
    { name: "files", kind: "FileSet", required: false },
    { name: "model", kind: "ModelArtifact", required: false },
    { name: "metrics", kind: "MetricSet", required: false },
  ],
  outputPorts: [],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "external-write",
  // Only converting a dataset to another format needs a query engine.
  usesEngine: (config) => ((config as SaveFilesAdapterConfig | undefined)?.dataFormat ?? "original") !== "original",
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: SaveFilesAdapterConfig, context): Promise<ValidateResult> {
    const parsed = saveFilesAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    if (context && context.connectedInputPorts.length === 0) {
      return { ok: false, issues: [{ severity: "error", message: "Connect something to save: a dataset, files, a model or metrics." }] };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<SaveFilesAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const folder = parseFolderPath(config.folder);
    if (!folder.ok || folder.segments.length === 0) return fail(folder.ok ? "Give a folder inside the project folder to save into." : folder.message);

    // Say early if there is nowhere to write, before anything is loaded.
    const access = await accessProjectFolder(config.projectId, { prompt: false });
    if (!access.ok) return fail(access.reason);

    const built = await buildSaveItems(ctx);
    if (!built.ok) return fail(built.message); // nothing has been written yet
    const items = built.items;

    const written: WrittenFile[] = [];
    for (const item of items) {
      try {
        ctx.onProgress?.(written.length / items.length, `Saving ${item.name}…`);
        const segments = [...folder.segments, ...(item.subfolder ? item.subfolder.split("/") : [])];
        if (config.onExisting === "append") {
          // made from the file that is there, written over it; a file that is not there is made new
          const existing = await readBytesFrom(access.root, segments, item.name);
          const data = item.combine ? item.combine(existing) : item.data;
          written.push(await writeFileInto(access.root, segments, item.name, data, "replace"));
          continue;
        }
        const main = await writeFileInto(access.root, segments, item.name, item.data, config.onExisting);
        written.push(main);
        void recordActivity(config.projectId, { kind: "export", action: `Saved ${main.path}`, target: "Save Files", detail: `${main.bytes.toLocaleString("en-US")} bytes` });
        if (item.sidecar) written.push(await writeFileInto(access.root, segments, `${main.path.split("/").pop()}.label.txt`, item.sidecar, "replace"));
      } catch (err) {
        const saved = written.length > 0 ? ` ${written.length} of ${items.length} file${items.length === 1 ? " was" : "s were"} saved before it stopped: ${written.map((w) => w.path).join(", ")}.` : "";
        return fail(`Could not save "${item.name}" to the project folder: ${describeFolderError(err)}${saved}`, written.map((w) => w.path));
      }
    }

    // the list of the files made for each value, with who each is for
    if (config.manifest && items.some((i) => i.meta)) {
      const cell = (v: string): string => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      const lines = [["value", "file", "rows", "recipient"].join(","), ...items.filter((i) => i.meta).map((i, at) => [i.meta!.value, written.filter((w) => !w.path.endsWith(".label.txt"))[at]?.path.split("/").pop() ?? i.name, String(i.meta!.rows), config.manifest?.recipients?.[i.meta!.value] ?? ""].map(cell).join(","))];
      try {
        written.push(await writeFileInto(access.root, [...folder.segments], "distribution.csv", `${lines.join("\n")}\n`, "replace"));
      } catch (err) {
        return fail(`The files were saved but their list could not be: ${describeFolderError(err)}`, written.map((w) => w.path));
      }
    }

    const describe = (w: WrittenFile) => (w.replaced ? `${w.path} (replaced the existing file)` : w.renamed ? `${w.path} (an existing file was kept)` : w.path);
    const replacedCount = written.filter((w) => w.replaced).length;
    const note =
      `Saved ${written.length} file${written.length === 1 ? "" : "s"} to ${config.folder.trim().replace(/[\\/]+$/, "")}/ in the project folder: ${written.map((w) => w.path.slice(folder.segments.join("/").length + 1)).join(", ")}.` +
      (replacedCount > 0 ? ` Overwrote ${replacedCount} existing file${replacedCount === 1 ? "" : "s"}.` : "") +
      (config.manifest && items.some((i) => i.meta) ? " Who each file is for is listed in distribution.csv; this step sends nothing." : "");
    return { ok: true, outputs: {}, diagnostics: written.map(describe), note };
  },
};
