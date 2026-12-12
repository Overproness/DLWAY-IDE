"use client";

// The Export panel (M6, §3.6): the open model as a PyTorch script (with a trained run's weights if wanted), a notebook, a Keras or scikit-learn script, a TensorFlow.js script for Node, a trained
// TensorFlow.js model or its ONNX file (checked first), or a portable project (the model, its dataset and a Python runner, written into the project's folder or a zip, so the design can be trained outside the browser, which is also what
// "Open in Desktop" does). The work is in lib/export and lib/portable; this is what stops each export and why, where it goes, which edited files to keep and what to run afterwards.

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Cpu, Download, FolderOpen, Loader2, RotateCw } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { resolveMediaRef } from "@/lib/dataHub/mediaStore";
import { buildNotebook } from "@/lib/export/notebook";
import { buildScript } from "@/lib/export/script";
import { buildKerasExport, kerasWeightsRefusal } from "@/lib/export/keras";
import { buildNodeExport } from "@/lib/export/node";
import { NODE_EXPORT_MAX_CELLS, SCRIPT_EXPORT_MAX_CELLS, writeTableFile } from "@/lib/export/wholeTableFile";
import { loadRuntimeFiles } from "@/lib/deploy/bundle/runtimeFiles";
import { runOnnxCheck } from "@/lib/deploy/onnx/check";
import { resolveSignature } from "@/lib/deploy/signature/resolve";
import { loadClassicalModelOfAsset } from "@/lib/ml/classical/register";
import { onnxRefusal, toOnnx } from "@/lib/ml/classical/onnx";
import { loadTf } from "../deployment/studioTf";
import { zipSync } from "fflate";
import { ZipWriter } from "@/lib/dataHub/bundle/zip";
import { createBlobSink } from "@/lib/portable/blobSink";
import { downloadBlob } from "@/lib/download";
import { pytorchWeights, tfjsModelFiles } from "@/lib/export/trainedWeights";
import { asWorkspaceFiles, type ExportFile } from "@/lib/export/workspaceFiles";
import { browserModelAssetId, readBrowserModelArtifact } from "@/lib/ml/browserModels";
import { listTrainingRuns, type RunSummary } from "@/lib/ml/runHistory";
import { applyFileChanges, openWorkspaceFile } from "@/lib/workspace-store";
import { desktopUrl, gpuCommands, launchDesktop, type LaunchResult } from "@/lib/portable/desktop";
import { buildPortableProject, type BuiltProject, type ExportDesign } from "@/lib/portable/export";
import { engineLabelValues, wholeTableStandIn, type WholeTable } from "@/lib/portable/data/exportFromEngine";
import { fromBuilderGraph, portabilityOf, type PortabilityDiagnostic } from "@/lib/portable/ir/fromBuilderGraph";
import { PortableWriteError, planWrite, readProjectIndex, writePortableProject, type FileDecision, type PlannedFile, type WriteReport } from "@/lib/portable/write";
import { writeProjectZip, ZIP_DATA_LIMIT_BYTES, type ZipPlan } from "@/lib/portable/zip";
import { accessProjectFolder, NO_FOLDER_SUPPORT } from "@/lib/pipelines/portability/projectFolder";
import { getActiveProject, getAsset, noteActivity } from "@/lib/project-store";
import type { SharedDataset } from "@/components/studio/builder/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { nonNumericInputs, textColumnsMessage, textReading } from "@/components/studio/builder/datasetHints";
import { collectOutputHeads } from "@/components/studio/builder/tfCodeGenerator";
import { cn } from "@/lib/utils";
import { formatBytes, plural } from "../datahub/ui/format";
import { HubButton, Segmented } from "../datahub/ui/hub";
import { CopyButton } from "../research/kit";

interface ExportPortableDialogProps {
  /** "export" starts on the portable project, "code" on the PyTorch script. "desktop" writes the project, opens DLWAY Desktop on it (the "Scale to GPU" flow) and always prepares a run. */
  intent?: "export" | "desktop" | "code";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The model on the canvas, as it is now. Null, with `designNote` saying why, when there is nothing to export. */
  design: ExportDesign | null;
  designNote?: string | null;
  /** The dataset the Model Builder trains on, when its rows are all in memory. */
  dataset: SharedDataset | null;
  /** Why there is no `dataset`, when the active one cannot be exported. */
  datasetNote?: string | null;
  /** A table too big for the page that the data engine holds: with no `dataset`, the portable project is written from it by the engine, over every row (lib/portable/data/exportFromEngine.ts). */
  wholeTable?: { name: string; totalRows: number; headers: string[]; mlSchema?: DatasetMLSchema; open: () => Promise<WholeTable> } | null;
}

type Format = "script" | "notebook" | "keras" | "node" | "model" | "onnx" | "project";

const FORMATS: { value: Format; label: string; about: string }[] = [
  { value: "script", label: "PyTorch script", about: "One .py to read and run, with its data and requirements" },
  { value: "notebook", label: "Notebook", about: "A .ipynb for Colab or Jupyter: training, curves and an ONNX check" },
  { value: "keras", label: "Keras / scikit-learn", about: "A script for TensorFlow or scikit-learn, with the data as CSV (as Parquet for a table the page does not hold). Works for designs the PyTorch path does not carry" },
  { value: "node", label: "TensorFlow.js (Node)", about: "The Studio's own training code as a Node script, with the data as CSV" },
  { value: "model", label: "Trained model", about: "The model a run trained, as TensorFlow.js writes it: model.json and weights.bin" },
  { value: "onnx", label: "Trained model as ONNX", about: "Checked in ONNX Runtime Web against TensorFlow.js before you get the file; a classical model is written by its own writer" },
  { value: "project", label: "Portable project", about: "The model, its data and a Python runner, to train outside the browser or in DLWAY Desktop" },
];

/** A run's line in the choice of weights. */
const runLabel = (run: RunSummary) => `${new Date(run.ranAt).toLocaleString()}${run.metrics?.valAccuracy !== undefined ? `, val accuracy ${run.metrics.valAccuracy.toFixed(3)}` : run.metrics?.valLoss !== undefined ? `, val loss ${run.metrics.valLoss.toFixed(3)}` : ""}`;

/** The rows a data file past this size is left out of by default (D4). */
const DATA_BY_DEFAULT = 100 * 1024 * 1024;

type Check =
  | { kind: "stop"; title: string; message: string }
  | { kind: "not-portable"; blockers: PortabilityDiagnostic[] }
  | { kind: "data"; diagnostics: PortabilityDiagnostic[] }
  | { kind: "ready"; designName: string; datasetName: string; rows: number; notes: PortabilityDiagnostic[] };

type Phase =
  | { kind: "idle" }
  | { kind: "working"; label: string }
  | { kind: "decide"; built: BuiltProject; previous: Awaited<ReturnType<typeof readProjectIndex>>; conflicts: PlannedFile[]; root: FileSystemDirectoryHandle }
  | { kind: "done"; built: BuiltProject; report: WriteReport | null; zip: (ZipPlan & { bytes: number }) | null }
  | { kind: "error"; message: string };

const NO_HASH = `sha256:${"0".repeat(64)}`;

function preflight(design: ExportDesign | null, designNote: string | null | undefined, dataset: SharedDataset | null, datasetNote: string | null | undefined, rows?: number): Check {
  if (!getActiveProject()) return { kind: "stop", title: "Nothing to export", message: "No project is open." };
  if (!design) return { kind: "stop", title: "Nothing to export", message: designNote ?? "Draw a model in the Model Builder first." };
  const portability = portabilityOf(design.graph);
  if (!portability.portable) return { kind: "not-portable", blockers: portability.blockers };
  if (!dataset) return { kind: "stop", title: "No dataset to train on", message: datasetNote ?? "Choose a dataset in the Model Builder: the exported project carries the data the model trains on." };
  const compiled = fromBuilderGraph({ graph: design.graph, designId: design.id, graphHash: NO_HASH, dataset, training: design.training });
  if (!compiled.ok) return { kind: "data", diagnostics: compiled.diagnostics.filter((d) => d.severity === "blocker") };
  return { kind: "ready", designName: design.name, datasetName: dataset.name, rows: rows ?? dataset.records.length, notes: compiled.notes };
}

/** What the data engine says of a whole table before the design is checked against it: the classes of each target. */
type WholeFacts = { labels: Record<string, string[]> } | { error: string };

export function ExportPortableDialog({ intent = "export", open, onOpenChange, design, designNote, dataset, datasetNote, wholeTable }: ExportPortableDialogProps) {
  const desktop = intent === "desktop";
  const [launch, setLaunch] = useState<"idle" | "opening" | LaunchResult>("idle");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  // Files the engine wrote to the browser's disk for a table too big for the page: they live until what was made from them is saved (or given up), then go.
  const held = useRef<(() => Promise<void>)[]>([]);
  const releaseHeld = async () => {
    const releases = held.current;
    held.current = [];
    await Promise.all(releases.map((release) => release().catch(() => undefined)));
  };
  useEffect(() => () => void releaseHeld(), []);
  const [decisions, setDecisions] = useState<Record<string, FileDecision>>({});
  const [createRun, setCreateRun] = useState(true);
  const [chosenFormat, setFormat] = useState<Format>(intent === "code" ? "script" : "project");
  const [weightsRun, setWeightsRun] = useState("");
  const [dataChoice, setIncludeData] = useState<boolean | null>(null);
  // A table the engine holds has no rows here to name the target's classes from: the engine reads them (again when the design's targets change).
  const whole = open && !dataset ? (wholeTable ?? null) : null;
  const nodesRef = useRef(design?.graph.nodes);
  useEffect(() => {
    nodesRef.current = design?.graph.nodes;
  });
  const targetsKey = design ? JSON.stringify(collectOutputHeads(design.graph.nodes).map((head) => [head.targetColumn, head.taskType])) : "";
  const [wholeFacts, setWholeFacts] = useState<WholeFacts | null>(null);
  const openWhole = whole?.open;
  const wholeName = whole?.name;
  useEffect(() => {
    if (!openWhole || !nodesRef.current) return;
    let current = true;
    setWholeFacts(null);
    openWhole()
      .then((table) => engineLabelValues(table, nodesRef.current ?? [], wholeName))
      .then(
        (labels) => current && setWholeFacts({ labels }),
        (error) => current && setWholeFacts({ error: error instanceof Error ? error.message : String(error) }),
      );
    return () => {
      current = false;
    };
  }, [openWhole, wholeName, targetsKey]);
  const standIn = useMemo<SharedDataset | null>(() => (whole && wholeFacts && "labels" in wholeFacts ? wholeTableStandIn({ name: whole.name, headers: whole.headers, mlSchema: whole.mlSchema, labelValues: wholeFacts.labels, totalRows: whole.totalRows }) : null), [whole, wholeFacts]);
  const check = useMemo<Check | null>(() => {
    if (!open) return null;
    if (whole && design && !wholeFacts) return { kind: "stop", title: "Reading the table", message: `The data engine is reading the classes of ${whole.name}'s target…` };
    if (whole && design && wholeFacts && "error" in wholeFacts) return { kind: "stop", title: "This table cannot be exported", message: wholeFacts.error };
    return preflight(design, designNote, dataset ?? standIn, datasetNote, whole?.totalRows);
  }, [open, design, designNote, dataset, standIn, datasetNote, whole, wholeFacts]);
  // The runs of this design that kept a model in the browser: where trained weights can come from. ONNX can also come from a classical model.
  const kept = useMemo(() => {
    const projectId = open && design ? getActiveProject()?.id : null;
    if (!projectId || !design) return [] as RunSummary[];
    return listTrainingRuns(projectId, { modelGraphId: design.id }).filter((run) => run.runtime === "browser-tfjs" && !!run.modelPath?.startsWith("browser:"));
  }, [open, design]);
  const trained = useMemo(() => kept.filter((run) => !run.classical), [kept]);
  const kerasRefusal = useMemo(() => (design ? kerasWeightsRefusal(design.graph.nodes) : null), [design]);
  const ready = check?.kind === "ready";
  const available: Record<Format, boolean> = { script: ready, notebook: ready, keras: !!design && !!(dataset ?? standIn) && check?.kind !== "stop", node: !!design && !!(dataset ?? standIn) && check?.kind !== "stop", model: trained.length > 0, onnx: kept.length > 0, project: ready };
  const format: Format | null = desktop ? (ready ? "project" : null) : available[chosenFormat] ? chosenFormat : (FORMATS.find((entry) => available[entry.value])?.value ?? null);
  // What is exported trains the way its code is written (Keras in Python, the rest as the browser does): said when a column of text would not be read as it is.
  const reading = open && design && format && format !== "model" && format !== "onnx" ? textReading(design.graph.nodes, format === "keras" ? "remote" : "browser") : null;
  const textColumns = reading && design && dataset ? nonNumericInputs(dataset, design.graph.nodes) : [];
  const textWarning = reading && textColumns.length > 0 ? textColumnsMessage(textColumns, reading) : null;
  // Which formats can carry (or are made from) a run's weights.
  const weightRuns = format === "onnx" ? kept : format === "keras" && kerasRefusal ? [] : format === "script" || format === "notebook" || format === "keras" || format === "model" ? trained : [];
  const weights = weightRuns.find((run) => run.id === weightsRun) ?? (format === "model" || format === "onnx" ? weightRuns[0] : undefined);
  const dataBytes = useMemo(() => (open && dataset ? new Blob([JSON.stringify(dataset.records.slice(0, 200))]).size * Math.max(1, dataset.records.length / 200) : 0), [open, dataset]);
  const includeData = dataChoice ?? dataBytes <= DATA_BY_DEFAULT;
  const canWriteFolder = typeof window !== "undefined" && typeof (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";

  // A table the page does not hold cannot be added to the project's files with its data: they are text, and the Parquet would be read into the page as rows to make one.
  const bigData = !!whole && includeData && (format === "script" || format === "keras" || format === "node");

  const close = (next: boolean) => {
    if (!next) {
      void releaseHeld();
      setLaunch("idle");
      setPhase({ kind: "idle" });
      setDecisions({});
      setWeightsRun("");
    }
    onOpenChange(next);
  };

  /** Builds the files for the open design. Reads the images of an image dataset as it goes. `carry` is for a file that is made from the project's own bytes (the script, the notebook): a table
   *  the engine holds then comes through the page like any other, not kept where the native engine put it. */
  const build = async (previous: BuiltProject["project"] | null, withRun = createRun || desktop, carry = false): Promise<BuiltProject> => {
    const project = getActiveProject();
    const source = dataset ?? standIn;
    if (!project || !design || !source) throw new Error("The model or its dataset changed while the export was starting. Try again.");
    await releaseHeld();
    const opened = !dataset && whole ? await whole.open() : null;
    const table = opened && carry ? { engine: opened.engine, reader: opened.reader } : opened;
    const result = await buildPortableProject({
      projectId: project.id,
      projectName: project.name,
      design,
      dataset: source,
      ...(table ? { wholeTable: table, onStage: (label: string) => setPhase({ kind: "working", label }) } : {}),
      previous,
      createRun: withRun,
      readImage: async (ref) => {
        const blob = await resolveMediaRef(ref);
        if (!blob) throw new Error(`The image ${ref} is not in this browser's storage any more. Re-import the dataset.`);
        return new Uint8Array(await blob.arrayBuffer());
      },
      onProgress: (done, total) => setPhase({ kind: "working", label: `Reading images ${done.toLocaleString()} of ${total.toLocaleString()}` }),
    });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join(" "));
    for (const reference of result.references) if (reference.release) held.current.push(reference.release);
    return result;
  };

  const fail = (error: unknown) => {
    void releaseHeld();
    setPhase({ kind: "error", message: error instanceof PortableWriteError || error instanceof Error ? error.message : String(error) });
  };

  // Called from the button's click: the browser only asks for folder permission inside one.
  const toFolder = async () => {
    try {
      setPhase({ kind: "working", label: "Opening the project folder" });
      const project = getActiveProject();
      if (!project) throw new Error("No project is open.");
      const access = await accessProjectFolder(project.id, { prompt: true });
      if (!access.ok) throw new Error(access.reason);
      const previous = await readProjectIndex(access.root);
      setPhase({ kind: "working", label: "Building the project" });
      const built = await build(previous);
      const plan = await planWrite(access.root, built, previous);
      if (plan.conflicts.length > 0) {
        setDecisions(Object.fromEntries(plan.conflicts.map((c) => [c.path, "keep" as FileDecision])));
        setPhase({ kind: "decide", built, previous, conflicts: plan.conflicts, root: access.root });
        return;
      }
      await writeIt(access.root, built, previous, {});
    } catch (error) {
      fail(error);
    }
  };

  const writeIt = async (root: FileSystemDirectoryHandle, built: BuiltProject, previous: Awaited<ReturnType<typeof readProjectIndex>>, chosen: Record<string, FileDecision>) => {
    try {
      const report = await writePortableProject(root, built, previous, chosen, (done, total, path) => setPhase({ kind: "working", label: `Writing ${done + 1} of ${total}: ${path}` }));
      await releaseHeld();
      setPhase({ kind: "done", built, report, zip: null });
      if (desktop) void openDesktop(built);
    } catch (error) {
      fail(error);
    }
  };

  /** Opens DLWAY Desktop on the project that was just written, and says whether anything seems to have answered. */
  const openDesktop = async (built: BuiltProject) => {
    setLaunch("opening");
    const result = await launchDesktop(desktopUrl({ projectId: built.project.id, runId: built.run?.id ?? null }));
    if (mounted.current) setLaunch(result);
  };

  const toZip = async () => {
    try {
      setPhase({ kind: "working", label: "Building the project" });
      const built = await build(null);
      const out = createBlobSink();
      const zip = await writeProjectZip(built, out.sink, (done, total) => setPhase({ kind: "working", label: `Packing ${done} of ${total}` }));
      const url = URL.createObjectURL(out.finish("application/zip"));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${built.designSlug}.dlway-project.zip`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      noteActivity(getActiveProject()?.id, "export", `Exported ${design?.name ?? "a design"} as a portable project zip`);
      await releaseHeld();
      setPhase({ kind: "done", built, report: null, zip });
    } catch (error) {
      fail(error);
    }
  };

  const saveZip = async (files: ExportFile[], name: string) => {
    if (!files.some((file) => file.blob)) return downloadBlob(new Blob([zipSync(Object.fromEntries(files.map((f) => [f.path, f.bytes]))) as BlobPart], { type: "application/zip" }), name);
    // A file on the browser's disk is streamed into the archive a piece at a time, so the page never holds it.
    const out = createBlobSink();
    const zip = new ZipWriter(out.sink);
    for (const file of files) {
      if (file.blob) await zip.addStream(file.path, file.blob.stream());
      else await zip.addBytes(file.path, file.bytes);
    }
    await zip.finish();
    downloadBlob(out.finish("application/zip"), name);
  };

  /** The trained model of the chosen run. */
  const artifactOf = async (run: RunSummary) => {
    const projectId = getActiveProject()?.id;
    const artifact = projectId && run.modelPath ? await readBrowserModelArtifact(projectId, run.modelPath) : null;
    if (!artifact) throw new Error("That run's model is not in this browser's storage any more.");
    return artifact;
  };

  /** The checked ONNX file of a run's model, or why there is none. */
  const onnxOf = async (run: RunSummary, title: string, slug: string): Promise<{ bytes: Uint8Array; note: string }> => {
    const projectId = getActiveProject()?.id;
    if (!projectId || !run.modelPath) throw new Error("That run's model is not in this browser's storage any more.");
    if (run.classical) {
      const file = await loadClassicalModelOfAsset(projectId, browserModelAssetId(run.modelPath));
      if (!file) throw new Error("That run's model is not in this browser's storage any more.");
      const refusal = onnxRefusal(file);
      if (refusal) throw new Error(refusal);
      return { bytes: toOnnx(file), note: `${slug}.onnx, written by the classical writer.` };
    }
    const artifact = await artifactOf(run);
    setPhase({ kind: "working", label: "Writing the ONNX file" });
    const [tf, runtime] = await Promise.all([loadTf(), loadRuntimeFiles()]);
    const { signature } = resolveSignature({ artifact, metadata: getAsset(browserModelAssetId(run.modelPath), projectId)?.metadata });
    const state = await runOnnxCheck({ artifact, signature, name: title, runtime, tf, onStage: (stage) => setPhase({ kind: "working", label: stage }) });
    if (state.status === "unavailable") throw new Error(`This model cannot be written as ONNX: ${state.unsupported.map((u) => `${u.layer} (${u.reason})`).join("; ") || state.reason}`);
    if (state.status !== "passed" || !state.onnx) throw new Error(state.status === "failed" ? state.message : "The check did not finish.");
    return { bytes: state.onnx, note: "ONNX Runtime Web gave TensorFlow.js's answers on the check inputs." };
  };

  /** The chosen format's files, what to call them, and the file to open when they are added to the project. */
  const filesOf = async (kind: Exclude<Format, "project">): Promise<{ files: ExportFile[]; folder: string; zip: string | null; open: string; note: string }> => {
    const title = design?.name ?? "DLWAY design";
    const slug = (title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "model").slice(0, 60);
    // A table the page does not hold: the engine writes its data file, over every row of its columns.
    const tableFile = async (format: "parquet" | "csv", maxCells: number, what: string) => {
      if (!whole) throw new Error("Choose a model and a dataset first.");
      const file = await writeTableFile(await whole.open(), { name: whole.name, columns: whole.headers, format, maxCells, maxBytes: ZIP_DATA_LIMIT_BYTES, what, onStage: (label) => setPhase({ kind: "working", label }) });
      if (file.release) held.current.push(file.release);
      return file;
    };
    if (kind === "keras") {
      const source = dataset ?? standIn;
      if (!design || !source) throw new Error("Choose a model and a dataset first.");
      const data = dataset || !includeData ? null : await tableFile("parquet", SCRIPT_EXPORT_MAX_CELLS, "script's data file");
      const made = buildKerasExport({ nodes: design.graph.nodes, connections: design.graph.connections, dataset: source, training: design.training, name: design.name, ...(weights ? { weights: await artifactOf(weights) } : {}), ...(!dataset ? { data: { file: "data.parquet", bytes: data?.bytes ?? new Uint8Array(), ...(data?.blob ? { blob: data.blob } : {}) } } : {}) });
      const files = includeData ? made.files : made.files.filter((f) => !/\.(csv|parquet)$/.test(f.path));
      const dataFile = dataset ? "data.csv" : "data.parquet";
      return { files, folder: slug, zip: `${made.filename.replace(/\.py$/, "")}.zip`, open: made.filename, note: `${includeData ? "With its data and requirements" : `Without the data: put it beside the script as ${dataFile}`}${weights ? ", and the trained weights" : ""}.` };
    }
    if (kind === "node") {
      const source = dataset ?? standIn;
      if (!design || !source) throw new Error("Choose a model and a dataset first.");
      const data = dataset || !includeData ? null : await tableFile("csv", NODE_EXPORT_MAX_CELLS, "Node script's CSV");
      const made = buildNodeExport({ nodes: design.graph.nodes, connections: design.graph.connections, dataset: source, training: design.training, name: design.name, ...(!dataset ? { data: { bytes: data?.bytes ?? new Uint8Array() } } : {}) });
      if (!made.ok) throw new Error(made.reason);
      const files = includeData ? made.files : made.files.filter((f) => !f.path.endsWith(".csv"));
      return { files, folder: slug, zip: `${slug}-node.zip`, open: made.filename, note: "npm install, then node train.mjs." };
    }
    if (kind === "onnx") {
      if (!weights) throw new Error("Train this model first: there is no trained run of it.");
      const made = await onnxOf(weights, title, slug);
      return { files: [{ path: `${slug}.onnx`, bytes: made.bytes }], folder: slug, zip: null, open: `${slug}.onnx`, note: made.note };
    }
    if (kind === "model") {
      if (!weights) throw new Error("Train this model first: there is no trained run of it.");
      return { files: tfjsModelFiles(await artifactOf(weights)), folder: slug, zip: `${slug}-tfjs-model.zip`, open: "model.json", note: "Load it with tf.loadLayersModel(\"model.json\")." };
    }
    const built = await build(null, kind === "notebook" ? true : createRun, true);
    if (kind === "notebook") {
      let trained: Uint8Array | undefined;
      if (weights) {
        const converted = pytorchWeights(built, await artifactOf(weights));
        if (!converted.ok) throw new Error(converted.reason);
        trained = converted.bytes;
      }
      const made = buildNotebook(built, { title, ...(trained ? { weights: trained } : {}) });
      if (!made.ok) throw new Error(made.reason);
      return { files: [{ path: made.filename, bytes: new TextEncoder().encode(JSON.stringify(made.notebook)) }], folder: slug, zip: null, open: made.filename, note: made.leftOut.length ? "Some files were too large to carry: the notebook says where to put them." : "Open it in Colab or Jupyter and run the cells from the top." };
    }
    let trainedWeights: Uint8Array | undefined;
    if (weights) {
      const converted = pytorchWeights(built, await artifactOf(weights));
      if (!converted.ok) throw new Error(converted.reason);
      trainedWeights = converted.bytes;
    }
    const made = buildScript(built, { title, ...(trainedWeights ? { weights: trainedWeights } : {}) });
    if (!made.ok) throw new Error(made.reason);
    const files = includeData ? made.files : made.files.filter((f) => !/\.(parquet|png|jpe?g|gif|webp|bmp)$/i.test(f.path));
    const note = `${made.filename}${includeData ? ", its data" : " (without the data)"} and requirements${trainedWeights ? ", with the trained weights" : ""}.`;
    return { files, folder: built.designSlug, zip: `${built.designSlug}-pytorch-script.zip`, open: made.filename, note };
  };

  /** A line in the project's activity: what left the project, and how. */
  const note = (kind: Exclude<Format, "project">, how: string) => noteActivity(getActiveProject()?.id, "export", `Exported ${design?.name ?? "a design"} as ${FORMATS.find((entry) => entry.value === kind)?.label ?? kind}${weights ? " with a run's weights" : ""}: ${how}`);

  /** Saves the chosen format as a download. */
  const download = async (kind: Exclude<Format, "project">) => {
    try {
      setPhase({ kind: "working", label: "Building the export" });
      await releaseHeld();
      const made = await filesOf(kind);
      if (made.zip === null) downloadBlob(new Blob([made.files[0].bytes as BlobPart], { type: made.files[0].path.endsWith(".ipynb") ? "application/x-ipynb+json" : "application/octet-stream" }), made.files[0].path);
      else await saveZip(made.files, made.zip);
      await releaseHeld();
      note(kind, "downloaded");
      toast.success(`Saved ${made.zip ?? made.files[0].path}`, { description: made.note });
      setPhase({ kind: "idle" });
    } catch (error) {
      fail(error);
    }
  };

  /** Adds the chosen format to the project's files, ready to run in the Code editor or on an attached kernel. */
  const addToProject = async (kind: Exclude<Format, "project">) => {
    try {
      setPhase({ kind: "working", label: "Adding to the project" });
      const made = await filesOf(kind);
      const folder = `export/${made.folder}`;
      const added = await asWorkspaceFiles(made.files, folder);
      applyFileChanges(added.files);
      note(kind, `added to the project under ${folder}`);
      const path = added.files[`${folder}/${made.open}`] !== undefined ? `${folder}/${made.open}` : Object.keys(added.files)[0];
      window.setTimeout(() => openWorkspaceFile(path), 80);
      toast.success(`Added to ${folder}`, { description: added.leftOut.length ? `${added.leftOut.length > 3 ? `${added.leftOut.length} binary files were` : `${added.leftOut.join(", ")} ${added.leftOut.length === 1 ? "is binary and was" : "are binary and were"}`} left out: download the export to get ${added.leftOut.length === 1 ? "it" : "them"}.` : made.note });
      close(false);
    } catch (error) {
      fail(error);
    }
  };

  const working = phase.kind === "working";
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-[560px] gap-0 overflow-hidden rounded-[14px] border-border bg-background p-0 sm:rounded-[14px]">
        <div className="border-b border-border/70 px-5 pb-3.5 pt-4 pr-12">
          <DialogTitle className="font-display text-[15px] font-semibold tracking-tight">{desktop ? "Open in DLWAY Desktop" : "Export"}</DialogTitle>
          <DialogDescription className="mt-1 text-[12.5px] leading-snug text-muted-foreground">
            {desktop
              ? "Writes the open model, its dataset and a run to the project folder, then opens DLWAY Desktop on it to train on this computer's GPU. The run comes back to the Runs tab when it finishes."
              : "The open model and its data, to read, run and train outside DLWAY."}
          </DialogDescription>
        </div>
        <div className="max-h-[60vh] space-y-3 overflow-y-auto px-5 py-4 text-[12.5px] leading-snug">
          {check?.kind === "stop" && (
            <Notice title={check.title}>{check.message}</Notice>
          )}
          {check?.kind === "not-portable" && (
            <Notice title="This model cannot be exported yet" tone="warn">
              <p className="mb-1.5">{plural(check.blockers.length, "thing")} keep{check.blockers.length === 1 ? "s" : ""} it browser-only:</p>
              <ul className="space-y-1.5">{check.blockers.map((b) => <li key={b.id}>• {b.message}</li>)}</ul>
            </Notice>
          )}
          {check?.kind === "data" && (
            <Notice title="The model and the dataset do not fit together yet" tone="warn">
              <ul className="space-y-1.5">{check.diagnostics.map((d) => <li key={d.id}>• {d.message}</li>)}</ul>
            </Notice>
          )}
          {!desktop && phase.kind === "idle" && format && (
            <fieldset className="space-y-1">
              <legend className="mb-1 text-muted-foreground">What to export</legend>
              {FORMATS.filter((entry) => available[entry.value]).map((entry) => (
                <label key={entry.value} className={cn("flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-1.5", format === entry.value ? "border-primary/60 bg-primary/[0.06]" : "border-border/70")}>
                  <input type="radio" name="export-format" checked={format === entry.value} onChange={() => setFormat(entry.value)} className="mt-[3px] accent-[hsl(var(--primary))]" />
                  <span className="min-w-0">
                    <span className="font-medium">{entry.label}</span>
                    <span className="block text-[11.5px] text-muted-foreground">{entry.about}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {!desktop && phase.kind === "idle" && weightRuns.length > 0 && (
            <label className="flex items-center gap-2 text-muted-foreground">
              <span className="shrink-0">Trained weights</span>
              <select aria-label="Trained weights" value={weights?.id ?? ""} onChange={(event) => setWeightsRun(event.target.value)} className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[12px] text-foreground">
                {format !== "model" && format !== "onnx" && <option value="">none: train from the start</option>}
                {weightRuns.map((run) => (
                  <option key={run.id} value={run.id}>{runLabel(run)}</option>
                ))}
              </select>
            </label>
          )}
          {!desktop && phase.kind === "idle" && format === "keras" && kerasRefusal && trained.length > 0 && <p className="text-[11.5px] text-muted-foreground">{kerasRefusal}</p>}
          {!desktop && phase.kind === "idle" && (format === "script" || format === "keras" || format === "node") && (
            <label className="flex items-center gap-2 text-muted-foreground">
              <input type="checkbox" checked={includeData} onChange={(event) => setIncludeData(event.target.checked)} className="h-3.5 w-3.5 accent-[hsl(var(--primary))]" />
              Include the data
            </label>
          )}
          {textWarning && phase.kind === "idle" && (
            <Notice title="Not every input is a number" tone="warn">{textWarning}</Notice>
          )}
          {check?.kind === "ready" && phase.kind === "idle" && (
            <>
              {format === "project" && (
                <p>
                  <span className="font-semibold">{check.designName}</span> on <span className="font-semibold">{check.datasetName}</span> ({plural(check.rows, "row")}) can be exported. It writes <code className="font-mono text-[11.5px]">dlway.json</code> and a{" "}
                  <code className="font-mono text-[11.5px]">dlway/</code> folder: the model as <code className="font-mono text-[11.5px]">ir.json</code> and PyTorch code, the data as Parquet, the runner, and a run waiting to be started.
                </p>
              )}
              {whole && format === "project" && (
                <p className="text-muted-foreground">
                  This table is too big for the page, so the data engine writes the data file over every row and the page never holds them. A text column among the inputs, or a date, stops the export with its name; the browser can train on the sample only.
                </p>
              )}
              {whole && (format === "script" || format === "notebook" || format === "keras" || format === "node") && (
                <p className="text-muted-foreground">
                  This table is too big for the page, so the data engine writes the data file over every row ({format === "node" ? "a CSV" : "Parquet"}) and its bytes come to the page once, up to{" "}
                  {(format === "node" ? NODE_EXPORT_MAX_CELLS : SCRIPT_EXPORT_MAX_CELLS).toLocaleString("en-US")} values (rows times columns).
                  {format === "script" || format === "notebook" ? " A text column among the inputs, or a date, stops the export with its name." : ""}
                </p>
              )}
              {check.notes.length > 0 && (
                <details className="rounded-lg border border-border/70 px-3 py-2">
                  <summary className="cursor-pointer text-muted-foreground">{plural(check.notes.length, "note")} on how the browser differs from the canvas</summary>
                  <ul className="mt-2 space-y-1.5 text-muted-foreground">{check.notes.map((n) => <li key={n.id}>• {n.message}</li>)}</ul>
                </details>
              )}
              {!desktop && format === "project" && (
                <label className="flex items-center gap-2 text-muted-foreground">
                  <input type="checkbox" checked={createRun} onChange={(event) => setCreateRun(event.target.checked)} className="h-3.5 w-3.5 accent-[hsl(var(--primary))]" />
                  Also prepare a run (a <code className="font-mono text-[11.5px]">config.json</code> for the runner to start from)
                </label>
              )}
            </>
          )}
          {working && (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> {phase.label}…
            </p>
          )}
          {phase.kind === "decide" && (
            <>
              <Notice title="Some files were changed since they were written" tone="warn">
                Choose what to do with each. Nothing is overwritten unless you choose Replace.
              </Notice>
              <ul className="space-y-2">
                {phase.conflicts.map((file) => (
                  <li key={file.path} className="rounded-lg border border-border/70 px-3 py-2">
                    <p className="truncate font-mono text-[11.5px]" title={file.path}>{file.path}</p>
                    <p className="mb-1.5 text-muted-foreground">{file.status === "edited" ? "Edited since it was written." : "Already in the folder, and not written by DLWAY."}</p>
                    <Segmented<FileDecision>
                      size="sm"
                      value={decisions[file.path] ?? "keep"}
                      onChange={(value) => setDecisions((current) => ({ ...current, [file.path]: value }))}
                      options={[
                        { value: "keep", label: "Keep mine" },
                        { value: "replace", label: "Replace" },
                        { value: "keep-both", label: "Keep both" },
                      ]}
                    />
                  </li>
                ))}
              </ul>
            </>
          )}
          {phase.kind === "done" && <Done phase={phase} desktop={desktop} launch={launch} onRetry={() => void openDesktop(phase.built)} />}
          {phase.kind === "error" && (
            <Notice title="The export did not finish" tone="warn">
              {phase.message}
            </Notice>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 px-5 py-3">
          {phase.kind === "decide" ? (
            <>
              <HubButton variant="ghost" onClick={() => setPhase({ kind: "idle" })}>Back</HubButton>
              <HubButton variant="gradient" onClick={() => void writeIt(phase.root, phase.built, phase.previous, decisions)}>Write the project</HubButton>
            </>
          ) : phase.kind === "done" ? (
            <HubButton variant="gradient" onClick={() => close(false)}>Done</HubButton>
          ) : (
            <>
              <HubButton variant="ghost" onClick={() => close(false)}>{format ? "Cancel" : "Close"}</HubButton>
              {format && format !== "project" && (
                <>
                  {format !== "onnx" && format !== "model" && (
                    <HubButton
                      variant="outline"
                      disabled={working || bigData}
                      onClick={() => void addToProject(format)}
                      title={bigData ? "The project's files are text the editor holds whole: this table's data is too big for that. Download the export, or leave the data out." : "Into the project's files, ready to run in the Code editor or on an attached kernel"}
                    >
                      <FolderOpen aria-hidden className="mr-1.5 h-3.5 w-3.5" /> Add to the project
                    </HubButton>
                  )}
                  <HubButton variant="gradient" disabled={working} onClick={() => void download(format)}>
                    <Download aria-hidden className="mr-1.5 h-3.5 w-3.5" /> Download
                  </HubButton>
                </>
              )}
              {format === "project" && (
                <>
                  <HubButton variant="outline" disabled={working} onClick={() => void toZip()} title="A .dlway-project.zip to save, for a browser that cannot write to a folder">
                    <Download aria-hidden className="mr-1.5 h-3.5 w-3.5" /> Download a zip
                  </HubButton>
                  <HubButton variant="gradient" disabled={working || !canWriteFolder} onClick={() => void toFolder()} title={canWriteFolder ? (desktop ? "Write into the project's folder on disk, then open DLWAY Desktop" : "Write into the project's folder on disk") : NO_FOLDER_SUPPORT}>
                    {desktop ? <Cpu aria-hidden className="mr-1.5 h-3.5 w-3.5" /> : <FolderOpen aria-hidden className="mr-1.5 h-3.5 w-3.5" />}
                    {desktop ? "Write and open Desktop" : "Write to the project folder"}
                  </HubButton>
                </>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Notice({ title, tone, children }: { title: string; tone?: "warn"; children: React.ReactNode }) {
  return (
    <div className={cn("rounded-lg border px-3 py-2.5", tone === "warn" ? "border-hub-warn/40 bg-hub-warn/[0.06]" : "border-border/70 bg-foreground/[0.03]")}>
      <p className="mb-1 flex items-center gap-1.5 font-semibold">
        {tone === "warn" && <AlertTriangle aria-hidden className="h-3.5 w-3.5 text-hub-warn" />}
        {title}
      </p>
      <div className="text-foreground/85">{children}</div>
    </div>
  );
}

function Done({ phase, desktop, launch, onRetry }: { phase: Extract<Phase, { kind: "done" }>; desktop: boolean; launch: "idle" | "opening" | LaunchResult; onRetry: () => void }) {
  const { built, report, zip } = phase;
  const commands = (desktop ? gpuCommands(built.commands) : built.commands).join("\n");
  return (
    <>
      <p className="flex items-center gap-1.5 font-semibold">
        <Check aria-hidden className="h-4 w-4 text-hub-success" strokeWidth={2.5} />
        {report ? `Wrote ${plural(report.written.length, "file")} (${formatBytes(report.bytes)}) to the project folder.` : `Saved ${built.designSlug}.dlway-project.zip.`}
      </p>
      {report && report.unchanged.length > 0 && <p className="text-muted-foreground">{plural(report.unchanged.length, "file")} already up to date.</p>}
      {report && report.kept.length > 0 && <p className="text-muted-foreground">Kept your versions of {report.kept.join(", ")}.</p>}
      {report && report.keptBoth.length > 0 && <p className="text-muted-foreground">New versions written beside {report.keptBoth.map(([, copy]) => copy).join(", ")}.</p>}
      {zip && zip.excluded.length > 0 && (
        <Notice title="Some data was left out of the zip" tone="warn">
          {zip.excluded.map((e) => <p key={e.path}>{e.path}: {e.reason}. The project records it as stored outside, so the runner will say it is missing instead of failing.</p>)}
        </Notice>
      )}
      {desktop && report && (
        <Notice title={launch === "no-answer" ? "DLWAY Desktop didn't open" : launch === "opening" ? "Opening DLWAY Desktop…" : "DLWAY Desktop was asked to open"} tone={launch === "no-answer" ? "warn" : undefined}>
          {launch === "no-answer" ? (
            <p>Nothing answered the link. If DLWAY Desktop is not installed yet, install it and press Try again, or train the project yourself with the commands below.</p>
          ) : (
            <p>It finds this project by its id, and asks for the folder once if it has not seen it. When the run finishes, open the Runs tab here and press Check for new runs.</p>
          )}
          {launch !== "opening" && (
            <HubButton size="xs" variant="outline" className="mt-2" onClick={onRetry}>
              <RotateCw aria-hidden className="mr-1 h-3 w-3" /> Try again
            </HubButton>
          )}
        </Notice>
      )}
      {desktop && zip && <p className="text-muted-foreground">Open the downloaded zip in DLWAY Desktop (it extracts it), or unzip it and run the commands below.</p>}
      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-muted-foreground">{desktop ? "Or, to train it on the GPU yourself, from the project folder:" : "To train it with PyTorch, from the project folder:"}</span>
          <CopyButton text={commands} label="Copy" />
        </div>
        <pre className="overflow-x-auto rounded-lg border border-border/70 bg-foreground/[0.04] p-2.5 font-mono text-[11px] leading-relaxed">{commands}</pre>
      </div>
    </>
  );
}
