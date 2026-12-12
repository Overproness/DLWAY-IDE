// Builds the portable project for one design: every file, in memory, and the `dlway.json` that indexes them (docs/project-format.md).
//
// Pure apart from hashing and reading images: nothing here touches a folder. lib/portable/write.ts puts the files on disk, and a zip writer puts them in an
// archive; both take what this returns. The result is deterministic for the same inputs (the clock and the run id come in as arguments), so a test can
// compare it byte for byte and a second export of an unchanged design changes no file.

import { MAKE_WHEELHOUSE_PY, WHEELHOUSE_FILE } from "./wheelhouse";
import type { BuilderNodeData, Connection, SharedDataset, TrainingSettings } from "@/components/studio/builder/types";
import { exportDatasetVersion, type ExportedFile, type KnownImage, type ReferencedFile } from "./data/exportVersion";
import { engineLabelValues, exportDatasetVersionFromEngine, type WholeTable } from "./data/exportFromEngine";
import { canonicalJson, sha256 } from "./hash";
import { fromBuilderGraph, type PortabilityDiagnostic } from "./ir/fromBuilderGraph";
import { lowerToPyTorch } from "./lower/pytorch";
import { RUNNER_FILES } from "./runner/files.generated";
import {
  PROJECT_FORMAT,
  PROJECT_FORMAT_VERSION,
  RUNNER_TEMPLATE,
  datasetManifestSchema,
  environmentSchema,
  irSchema,
  projectConsistencyProblems,
  projectSchema,
  runConfigSchema,
  type Project,
} from "./schema";

/** What the Web Studio writes as `writer.version` in everything it produces. */
export const WRITER_VERSION = "web-studio@portable-1";

export interface ExportDesign {
  /** The design's id in the Web Studio (its `modelGraph` asset id, say). */
  id: string;
  name: string;
  graph: { nodes: BuilderNodeData[]; connections: Connection[]; viewport?: unknown };
  training: Partial<TrainingSettings>;
  /** The seed of the first run. Defaults to the Training settings' seed, then the compiler's. */
  seed?: number;
}

export interface ExportInput {
  projectId: string;
  projectName: string;
  design: ExportDesign;
  dataset: SharedDataset;
  /** The folder name of the dataset under `dlway/datasets/`. Defaults to a slug of its name. */
  datasetSlug?: string;
  /** Reads an image dataset's files by `media_ref`. */
  readImage?: (mediaRef: string) => Promise<Uint8Array>;
  /** What is known of the pictures without reading them (see `ExportDatasetInput.knownImages`): they come back in `references`, not `files`. */
  knownImages?: (mediaRefs: string[]) => Promise<ReadonlyMap<string, KnownImage>>;
  onProgress?: (done: number, total: number) => void;
  /**
   * The dataset's rows are in the data engine, not in `dataset.records` (a table of more rows than the page holds): the data file is written by the engine over every row
   * (lib/portable/data/exportFromEngine.ts), the split is decided from two columns of it, and the classes are read there. Tables of numbers only.
   */
  wholeTable?: WholeTable;
  /** Called with what a whole-table export is doing, for a progress display. */
  onStage?: (label: string) => void;
  /** The project's existing `dlway.json`: its other designs, datasets and runs are kept, and `revision` goes up by one. */
  previous?: Project | null;
  /** Make a pending run folder (config.json) so the runner can be started at once. Default true. */
  createRun?: boolean;
  /** For a deterministic export in a test. */
  now?: Date;
  runId?: string;
}

export interface BuiltProject {
  ok: true;
  /** Every file to write, relative to the project folder, `dlway.json` included (last). */
  files: ExportedFile[];
  /** Files the project holds whose bytes were not read (only when `knownImages` was given): the writer brings them to the folder. Zip and folder writers that were not told of them leave them out. */
  references: ReferencedFile[];
  project: Project;
  designSlug: string;
  datasetSlug: string;
  irHash: string;
  /** The pending run, when one was made. */
  run: { id: string; path: string } | null;
  notes: PortabilityDiagnostic[];
  /** The commands that start a run by hand. */
  commands: string[];
}

export type BuildResult = BuiltProject | { ok: false; diagnostics: PortabilityDiagnostic[] };

/** A name made safe as a folder name: lowercase letters, digits, dot, dash and underscore. */
export function toSlug(name: string, fallback: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[-._]+$/g, "")
    .slice(0, 48);
  return slug || fallback;
}

const encode = (text: string) => new TextEncoder().encode(text);
const json = (value: unknown) => encode(JSON.stringify(value, null, 2) + "\n");
const isoTime = (date: Date) => date.toISOString();

function requirements(image: boolean): string {
  return [
    "# Installed by the portable runner's `pip install -r`. torch is a range: install the build for your GPU (https://pytorch.org/get-started/locally/).",
    "torch>=2.3,<3",
    "numpy>=1.26",
    "pyarrow>=15",
    "safetensors>=0.4",
    ...(image ? ["pillow>=10"] : []),
    "# optional: writes model.onnx next to the weights",
    "# onnx>=1.16",
    "",
  ].join("\n");
}

function designReadme(slug: string, runId: string | null): string {
  const base = `dlway/designs/${slug}/pytorch`;
  return [
    "# Running this design outside the browser",
    "",
    "```sh",
    `python -m pip install -r ${base}/requirements.txt`,
    `python ${base}/runner/self_check.py --design dlway/designs/${slug}`,
    ...(runId ? [`python ${base}/runner/train.py --run dlway/runs/${runId} [--device cuda]`, `python ${base}/runner/evaluate.py --run dlway/runs/${runId} --split validation`] : []),
    "```",
    "",
    "Run these from the project folder (the one that holds `dlway.json`). `train.py` writes `events.jsonl` as it goes and `run.json` when it is done.",
    "",
    "To install on a computer with no internet, run `python make_wheelhouse.py` (in this folder) on one that has it, copy the `wheelhouse/` folder across, and install with `python -m pip install --no-index --find-links wheelhouse -r requirements.txt`.",
    "`model.py` is generated from `ir.json`; edits to it are kept but detach the design from the canvas. See `docs/project-format.md`.",
    "",
  ].join("\n");
}

export async function buildPortableProject(input: ExportInput): Promise<BuildResult> {
  const { design } = input;
  // A table the engine holds has no rows here to name its classes from: the engine names them.
  const dataset = input.wholeTable ? { ...input.dataset, labelValues: await engineLabelValues(input.wholeTable, design.graph.nodes, input.dataset.name) } : input.dataset;
  const now = input.now ?? new Date();
  const designSlug = toSlug(design.name, "design");
  const datasetSlug = input.datasetSlug ?? toSlug(dataset.name, "dataset");

  // graph.json is the design as the canvas holds it; ir.json is compiled from it.
  const graphDocument = { nodes: design.graph.nodes, connections: design.graph.connections, viewport: design.graph.viewport ?? { pan: { x: 0, y: 0 }, zoom: 1, gridSnap: true }, training: design.training };
  const graphHash = `sha256:${await sha256(canonicalJson(graphDocument))}`;
  const compiled = fromBuilderGraph({ graph: design.graph, designId: design.id, graphHash, dataset, training: design.training, seed: design.seed });
  if (!compiled.ok) return { ok: false, diagnostics: compiled.diagnostics };
  const ir = irSchema.parse(compiled.ir);
  const irHash = `sha256:${await sha256(canonicalJson(ir))}`;

  const designFolder = `dlway/designs/${designSlug}`;
  const files: ExportedFile[] = [
    { path: `${designFolder}/graph.json`, bytes: json(graphDocument) },
    { path: `${designFolder}/ir.json`, bytes: json(ir) },
    { path: `${designFolder}/pytorch/model.py`, bytes: encode(lowerToPyTorch(ir, { name: design.name, irHash })) },
    { path: `${designFolder}/pytorch/requirements.txt`, bytes: encode(requirements(!Array.isArray(ir.data.features))) },
    ...Object.entries(RUNNER_FILES).map(([name, text]) => ({ path: `${designFolder}/pytorch/runner/${name}`, bytes: encode(text) })),
  ];

  const exported = input.wholeTable
    ? await exportDatasetVersionFromEngine({ ir, dataset, table: input.wholeTable, slug: datasetSlug, holdOutSeed: design.training.seed, onStage: input.onStage })
    : await exportDatasetVersion({ ir, dataset, slug: datasetSlug, readImage: input.readImage, knownImages: input.knownImages, onProgress: input.onProgress, holdOutSeed: design.training.seed });
  files.push(...exported.files, { path: `dlway/datasets/${datasetSlug}/v${exported.manifest.versionNumber}/manifest.json`, bytes: json(datasetManifestSchema.parse(exported.manifest)) });

  const image = !Array.isArray(ir.data.features);
  const environment = environmentSchema.parse({
    formatVersion: PROJECT_FORMAT_VERSION,
    python: ">=3.10,<3.14",
    torch: ">=2.3,<3",
    torchBackend: "auto",
    packages: { numpy: ">=1.26", pyarrow: ">=15", safetensors: ">=0.4", ...(image ? { pillow: ">=10" } : {}), onnx: ">=1.16 (optional)" },
    tfjs: "4.22.0",
    runnerTemplate: RUNNER_TEMPLATE,
  });
  files.push({ path: "dlway/env/environment.json", bytes: json(environment) });

  let run: BuiltProject["run"] = null;
  if (input.createRun !== false) {
    const stamp = isoTime(now).replace(/[-:T]/g, "").slice(0, 14);
    const id = input.runId ?? `run_${stamp}_${(await sha256(`${irHash}${exported.contentHash}${stamp}`)).slice(0, 6)}`;
    const writer = { app: "web-studio" as const, version: WRITER_VERSION, at: isoTime(now) };
    const config = runConfigSchema.parse({
      formatVersion: PROJECT_FORMAT_VERSION,
      id,
      designId: design.id,
      irHash,
      datasetVersionId: exported.versionId,
      dataContentHash: exported.contentHash,
      training: ir.training,
      startFrom: null,
      createdBy: writer,
      ...(design.training?.xray ? { xray: true } : {}),
    });
    files.push({ path: `dlway/runs/${id}/config.json`, bytes: json(config) });
    run = { id, path: `dlway/runs/${id}` };
  }
  files.push({ path: `${designFolder}/pytorch/README.md`, bytes: encode(designReadme(designSlug, run?.id ?? null)) });
  files.push({ path: `${designFolder}/pytorch/${WHEELHOUSE_FILE}`, bytes: encode(MAKE_WHEELHOUSE_PY) });

  // dlway.json: this design and dataset version in, everything else the project already had left as it was.
  const previous = input.previous ?? null;
  const datasetBytes = exported.files.reduce((sum, file) => sum + file.bytes.byteLength, 0) + exported.references.reduce((sum, file) => sum + file.size, 0);
  const designEntry = { id: design.id, slug: designSlug, path: designFolder, irHash, portable: true, notPortable: [] };
  const version = { id: exported.versionId, number: exported.manifest.versionNumber, path: `dlway/datasets/${datasetSlug}/v${exported.manifest.versionNumber}`, treeId: exported.manifest.treeId, contentHash: exported.contentHash, rows: exported.rows, bytes: datasetBytes, storage: "folder" as const };
  const datasets = [...(previous?.datasets ?? [])];
  const at = datasets.findIndex((d) => d.id === exported.manifest.datasetId);
  if (at === -1) datasets.push({ id: exported.manifest.datasetId, slug: datasetSlug, versions: [version] });
  else datasets[at] = { ...datasets[at], versions: [...datasets[at].versions.filter((v) => v.id !== version.id && v.number !== version.number), version] };

  const fileHashes: Record<string, string> = { ...(previous?.files ?? {}) };
  for (const file of files) fileHashes[file.path] = `sha256:${await sha256(file.bytes)}`;
  for (const file of exported.references) fileHashes[file.path] = `sha256:${file.sha256}`;
  const project: Project = projectSchema.parse({
    ...(previous ?? {}),
    format: PROJECT_FORMAT,
    formatVersion: PROJECT_FORMAT_VERSION,
    id: input.projectId,
    name: input.projectName,
    revision: (previous?.revision ?? 0) + 1,
    writer: { app: "web-studio", version: WRITER_VERSION, at: isoTime(now) },
    designs: [...(previous?.designs ?? []).filter((d) => d.id !== design.id), designEntry],
    datasets,
    runs: previous?.runs ?? [],
    files: Object.fromEntries(Object.entries(fileHashes).sort(([a], [b]) => (a < b ? -1 : 1))),
  });
  const problems = projectConsistencyProblems(project);
  if (problems.length > 0) throw new Error(`The project index is inconsistent: ${problems.join("; ")}`);
  files.push({ path: "dlway.json", bytes: json(project) });

  const base = `${designFolder}/pytorch`;
  const commands = [
    `python -m pip install -r ${base}/requirements.txt`,
    `python ${base}/runner/self_check.py --design ${designFolder}`,
    ...(run ? [`python ${base}/runner/train.py --run ${run.path}`] : []),
  ];
  return { ok: true, files, references: exported.references, project, designSlug, datasetSlug, irHash, run, notes: compiled.notes, commands };
}
