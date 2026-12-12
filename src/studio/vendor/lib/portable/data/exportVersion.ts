// A dataset version, written the way the portable project keeps it: `dlway/datasets/<slug>/v<N>/` with the files a runner reads and a `manifest.json` that
// says what each is (docs/project-format.md, "Datasets").
//
//   Tabular   `data.parquet`: the feature columns the IR names, read in that order (`Number(value) || 0`, which is what the browser's generated code does to a
//             cell), the target column (class names as the strings the browser compares: `String(value)`; or a number for a regression), and `__split`.
//   Images    `images/<n>.<ext>` (the bytes the Data Hub holds, untouched) and `labels.parquet` with `path` (relative to the version folder), `label`, `__split`.
//
// Pure apart from hashing: the dataset comes in as rows, the files go out as bytes. Writing them to a folder or a zip is lib/portable/write.ts.

import { canonicalJson, sha256 } from "../hash";
import { assignSplit, type SplitLabel } from "./split";
import { writeParquet, type ParquetColumn } from "./parquet";
import { PROJECT_FORMAT_VERSION, type DatasetManifest, type Ir } from "../schema";

/** The dataset as the Builder holds it: enough to write the version. */
export interface DatasetRows {
  name: string;
  headers: string[];
  records: Record<string, string | number>[];
  datasetId?: string;
  versionId?: string;
  versionNumber?: number;
  /** The Web Studio's content id of the version, when it has one. */
  treeId?: string;
}

/** What is known of a picture without reading it: the facts the index and the manifest record (the desktop's Rust has hashed it where it lies). */
export interface KnownImage {
  /** SHA-256 of its bytes, lower-case hex. */
  sha256: string;
  size: number;
  /** `png`, `jpg`, `gif`, `webp` or `bmp`; null when the bytes are none of them. */
  extension: string | null;
}

export interface ExportDatasetInput {
  ir: Ir;
  dataset: DatasetRows;
  /** The dataset's folder name under `dlway/datasets/`. */
  slug: string;
  /** Reads the bytes of an image by the `media_ref` of its row. Needed (and only used) for an image dataset. */
  readImage?: (mediaRef: string) => Promise<Uint8Array>;
  /**
   * Tells what is known of pictures, by `media_ref`, in one call for the whole column. A picture it answers for is not read, and is not in `files`: it is in
   * `references`, and whoever writes the project brings its bytes to the folder (the desktop copies them from the project's store). A picture it leaves out is read.
   */
  knownImages?: (mediaRefs: string[]) => Promise<ReadonlyMap<string, KnownImage>>;
  /** Called as images are read, for a progress display. */
  onProgress?: (done: number, total: number) => void;
  /** The Builder's seed (Training settings), which picks the rows held out for validation. 42 when unset. */
  holdOutSeed?: number;
}

export interface ExportedFile {
  /** Relative to the project folder, `/`-separated. */
  path: string;
  bytes: Uint8Array;
}

/** A file of the version whose bytes were not read: only what the index records, and the picture it holds. */
export interface ReferencedFile {
  path: string;
  /** Lower-case hex. */
  sha256: string;
  size: number;
  mediaRef: string;
  /** The file's bytes, for a file the browser holds on its disk and not in the page (the data file of a table too big for the engine's memory, written by the engine to the origin-private
   *  file system: lib/dataHub/engine/types.ts `DiskFile`). The zip writer streams it; the folder writer does not take it (lib/portable/write.ts). */
  blob?: Blob;
  /** Deletes what `blob` is read from. Call it once the project is written, or given up: the Blob stops being readable. */
  release?: () => Promise<void>;
}

export interface ExportedDataset {
  files: ExportedFile[];
  /** Pictures that `knownImages` answered for (none unless it was given). Their paths are not in `files`. */
  references: ReferencedFile[];
  manifest: DatasetManifest;
  /** `sha256:…` of the sorted [path, sha256] pairs (docs/project-format.md, Conventions). */
  contentHash: string;
  versionId: string;
  rows: number;
  /** How many rows each split holds, for the dialog and the tests. */
  splits: Record<SplitLabel, number>;
}

const hashRef = (hex: string) => `sha256:${hex}` as const;
/** The path of a version's folder in the project. */
export const versionFolder = (slug: string, versionNumber: number | undefined) => `dlway/datasets/${slug}/v${versionNumber ?? 1}`;

function imageExtension(bytes: Uint8Array): string | null {
  const at = (i: number) => bytes[i];
  if (bytes.length > 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "png";
  if (bytes.length > 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "jpg";
  if (bytes.length > 6 && at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) return "gif";
  if (bytes.length > 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return "webp";
  if (bytes.length > 2 && at(0) === 0x42 && at(1) === 0x4d) return "bmp";
  return null;
}

/** The number a browser-trained model reads from a cell: `Number(value) || 0`. */
const asNumber = (value: unknown) => Number(value) || 0;

/** The column an image dataset from the Data Hub names each picture by. */
const SAMPLE_ID = "sample_id";

export async function exportDatasetVersion(input: ExportDatasetInput): Promise<ExportedDataset> {
  const { ir, dataset, slug } = input;
  const data = ir.data;
  const records = dataset.records;
  if (records.length === 0) throw new Error(`${dataset.name} has no rows loaded, so there is nothing to export.`);
  const versionNumber = dataset.versionNumber ?? 1;
  const folder = `dlway/datasets/${slug}/v${versionNumber}`;
  const imageData = !Array.isArray(data.features);
  const split = assignSplit({ records, headers: dataset.headers, holdOutColumn: data.task === "regression" ? null : data.target, image: imageData, seed: input.holdOutSeed });
  const splits: Record<SplitLabel, number> = { train: 0, validation: 0, test: 0, excluded: 0 };
  for (const label of split) splits[label]++;
  if (splits.train === 0) throw new Error(`No row of ${dataset.name} is marked "train", so there is nothing to train on.`);

  const files: ExportedFile[] = [];
  const references: ReferencedFile[] = [];
  const target: ParquetColumn =
    data.task === "regression" ? { name: data.target, type: "double", values: records.map((r) => asNumber(r[data.target])) } : { name: data.target, type: "string", values: records.map((r) => String(r[data.target])) };
  const splitColumn: ParquetColumn = { name: "__split", type: "string", values: split };

  if (Array.isArray(data.features)) {
    const missing = data.features.filter((name) => !dataset.headers.includes(name));
    if (missing.length > 0) throw new Error(`${dataset.name} has no column ${missing.map((m) => `“${m}”`).join(", ")}, which the model reads.`);
    const columns: ParquetColumn[] = data.features.map((name) => ({ name, type: "double", values: records.map((r) => asNumber(r[name])) }));
    files.push({ path: `${folder}/data.parquet`, bytes: writeParquet([...columns, target, splitColumn]) });
  } else {
    const { column } = data.features.image;
    if (!input.readImage) throw new Error("An image dataset needs a way to read its images.");
    const paths: string[] = [];
    const known = input.knownImages ? await input.knownImages([...new Set(records.map((r) => String(r[column])))]) : new Map<string, KnownImage>();
    for (let i = 0; i < records.length; i++) {
      const ref = String(records[i][column]);
      const fact = known.get(ref);
      const notAPicture = () => new Error(`Row ${i + 1} of ${dataset.name} (${ref}) is not a PNG, JPEG, GIF, WebP or BMP image.`);
      if (fact) {
        if (!fact.extension) throw notAPicture();
        const relative = `images/${String(i).padStart(6, "0")}.${fact.extension}`;
        paths.push(relative);
        references.push({ path: `${folder}/${relative}`, sha256: fact.sha256, size: fact.size, mediaRef: ref });
      } else {
        const bytes = await input.readImage(ref);
        const extension = imageExtension(bytes);
        if (!extension) throw notAPicture();
        const relative = `images/${String(i).padStart(6, "0")}.${extension}`;
        paths.push(relative);
        files.push({ path: `${folder}/${relative}`, bytes });
      }
      input.onProgress?.(i + 1, records.length);
    }
    // The Data Hub's own id for each picture travels with its row, so a prediction (the runner copies it into its output) can be traced back to the sample.
    const sampleIds: ParquetColumn[] = dataset.headers.includes(SAMPLE_ID) ? [{ name: SAMPLE_ID, type: "string", values: records.map((r) => String(r[SAMPLE_ID] ?? "")) }] : [];
    files.push({ path: `${folder}/labels.parquet`, bytes: writeParquet([{ name: "path", type: "string", values: paths }, ...sampleIds, target, splitColumn]) });
  }

  return finishVersion({ ir, dataset, slug, files, references, rows: records.length, splits });
}

/** What is left to do once a version's files are made: hash them, and write the manifest that lists them. The same for a table the page holds and one the data engine does. */
export async function finishVersion(input: { ir: Ir; dataset: Pick<DatasetRows, "headers" | "datasetId" | "versionId" | "versionNumber" | "treeId">; slug: string; files: ExportedFile[]; references: ReferencedFile[]; rows: number; splits: Record<SplitLabel, number> }): Promise<ExportedDataset> {
  const { ir, dataset, slug, files, references, rows, splits } = input;
  const data = ir.data;
  const imageData = !Array.isArray(data.features);
  const versionNumber = dataset.versionNumber ?? 1;
  const hashed = [
    ...(await Promise.all(files.map(async (file) => ({ path: file.path, sha256: hashRef(await sha256(file.bytes)), bytes: file.bytes.byteLength })))),
    ...references.map((file) => ({ path: file.path, sha256: hashRef(file.sha256), bytes: file.size })),
  ];
  hashed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const contentHash = hashRef(await sha256(canonicalJson(hashed.map((f) => [f.path, f.sha256]))));
  const versionId = dataset.versionId ?? `dsv_${contentHash.slice(7, 23)}`;
  // The columns of the file the runner reads: a table's features, or an image dataset's `path` column.
  const featureNames = Array.isArray(data.features) ? data.features : ["path"];

  const manifest: DatasetManifest = {
    formatVersion: PROJECT_FORMAT_VERSION,
    datasetId: dataset.datasetId ?? `ds_${slug}`,
    versionId,
    versionNumber,
    treeId: dataset.treeId ?? versionId,
    contentHash,
    files: hashed,
    rows,
    schema: [...featureNames.map((name) => ({ name, type: imageData ? "string" : "double" })), ...(imageData && dataset.headers.includes(SAMPLE_ID) ? [{ name: SAMPLE_ID, type: "string" }] : []), { name: data.target, type: data.task === "regression" ? "double" : "string" }, { name: "__split", type: "string" }],
    roles: { features: featureNames, target: data.target, split: "__split" },
    classes: data.classes,
    source: null,
  };
  return { files, references, manifest, contentHash, versionId, rows, splits };
}
