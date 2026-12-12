// A design as a notebook (M6): one .ipynb that rebuilds the portable project, trains it with the runner and checks the ONNX it writes, in Colab or Jupyter, with nothing from DLWAY.
//
// It is made from the portable project the Builder already exports (lib/portable/export.ts): the model as a readable PyTorch class in a cell of its own, the project's other files (the runner,
// the data, the configuration) written by one cell, then training, the curves, and the ONNX file run in ONNX Runtime beside the PyTorch model. So what it trains is what the browser trained
// (the runner is held to it by tests), and a person who never opens DLWAY again keeps the design, the data and the code.

import type { BuiltProject } from "@/lib/portable/export";

export interface NotebookCell {
  /** nbformat 4.5 wants one on every cell. */
  id?: string;
  cell_type: "markdown" | "code";
  metadata: Record<string, unknown>;
  source: string[];
  outputs?: never[];
  execution_count?: null;
}

export interface Notebook {
  nbformat: 4;
  nbformat_minor: 5;
  metadata: Record<string, unknown>;
  cells: NotebookCell[];
}

export interface NotebookOptions {
  /** The design's name, for the title. */
  title: string;
  /** Data this large (bytes) is not carried in the notebook: the cell asks for the file instead. */
  dataLimitBytes?: number;
  /** Weights a run trained (lib/export/trainedWeights.ts): a cell loads them and scores the held-out rows. */
  weights?: Uint8Array;
}

/** Weights larger than this are not carried inside the notebook. */
const WEIGHTS_LIMIT = 20 * 1024 * 1024;

export type NotebookResult = { ok: true; notebook: Notebook; filename: string; bytes: number; leftOut: string[] } | { ok: false; reason: string };

const DEFAULT_DATA_LIMIT = 6 * 1024 * 1024;

/** A cell's text as nbformat stores it: a list of lines, each but the last ending in a newline. */
function lines(text: string): string[] {
  const parts = text.replace(/\r\n/g, "\n").split("\n");
  return parts.map((line, i) => (i < parts.length - 1 ? `${line}\n` : line));
}
const md = (text: string): NotebookCell => ({ cell_type: "markdown", metadata: {}, source: lines(text) });
const code = (text: string, metadata: Record<string, unknown> = {}): NotebookCell => ({ cell_type: "code", metadata, source: lines(text), outputs: [], execution_count: null });

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** Python source for a dict of `path: base64` written as readable, short lines. */
function filesLiteral(entries: [string, string][]): string {
  const out: string[] = ["FILES = {"];
  for (const [path, data] of entries) {
    out.push(`    ${JSON.stringify(path)}: (`);
    for (let i = 0; i < data.length; i += 100) out.push(`        ${JSON.stringify(data.slice(i, i + 100))}`);
    out.push("    ),");
  }
  out.push("}");
  return out.join("\n");
}

export function buildNotebook(built: BuiltProject, options: NotebookOptions): NotebookResult {
  const designFolder = `dlway/designs/${built.designSlug}`;
  const find = (suffix: string) => built.files.find((file) => file.path === `${designFolder}/${suffix}`);
  const model = find("pytorch/model.py");
  const requirements = find("pytorch/requirements.txt");
  if (!model || !requirements) return { ok: false, reason: "The project has no PyTorch model to put in a notebook (this design is not portable)." };
  const run = built.run;
  if (!run) return { ok: false, reason: "The project has no run waiting to be started, so there is nothing for the notebook to train. Export with a run prepared." };

  const limit = options.dataLimitBytes ?? DEFAULT_DATA_LIMIT;
  const dataFiles = built.files.filter((file) => file.path.startsWith("dlway/datasets/"));
  // A data file on the browser's disk (a table too big for the page) is never carried: the notebook is one JSON file the page would have to hold, base64 and all.
  const onDisk = built.references.filter((reference) => reference.blob && reference.path.startsWith("dlway/datasets/"));
  const dataBytes = dataFiles.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  const carryData = onDisk.length === 0 && dataBytes <= limit;
  const dataPaths = [...dataFiles.map((file) => file.path), ...onDisk.map((reference) => reference.path)];
  const leftOut = carryData ? [] : [...dataPaths];

  // Everything that is not the model's own cell: the rest of the project, as one cell.
  const modelPath = model.path;
  const carried = built.files.filter((file) => file.path !== modelPath && (carryData || !file.path.startsWith("dlway/datasets/")) && (!file.path.startsWith(`${run.path}/`) || file.path === `${run.path}/config.json`));
  const entries: [string, string][] = carried.map((file) => [file.path, base64(file.bytes)]);
  const carryWeights = !!options.weights && options.weights.byteLength <= WEIGHTS_LIMIT;
  if (carryWeights) entries.push(["dlway_weights.safetensors", base64(options.weights!)]);
  else if (options.weights) leftOut.push("dlway_weights.safetensors");

  const packages = requirements.bytes.byteLength ? textOf(requirements.bytes).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
  // `%pip` hands the line to a shell, where `torch>=2.3,<3` unquoted means "write to a file called =2.3, and read from a file called 3": the install fails and nothing is installed (found by running
  // the notebook; Colab's shell does the same). A requirement with a comparison or a space is quoted; double quotes mean the same to bash and to cmd.
  const quoted = (requirement: string) => (/[<>=~!;\s*]/.test(requirement) ? `"${requirement}"` : requirement);
  const install = [...new Set([...packages, "onnx", "onnxruntime", "matplotlib"])].map(quoted);
  const python = `${designFolder}/pytorch/runner/train.py`;
  const total = built.files.reduce((sum, file) => sum + file.bytes.byteLength, 0);

  const cells: NotebookCell[] = [
    md(
      [
        `# ${options.title}`,
        "",
        `A DLWAY design, trained with PyTorch. This notebook rebuilds the project, trains it and checks the ONNX file it writes. Nothing here needs DLWAY.`,
        "",
        `- Design hash: \`${built.irHash}\``,
        `- Data: ${carryData ? "carried inside this notebook" : "**not carried** (too large): upload it where the data cell says"}`,
        "- The model is the class in the next cell. Edit it freely; the training cell reads `model.py` as it is.",
        "",
        "Run the cells from the top. On Colab, choose a GPU runtime first.",
      ].join("\n"),
    ),
    // `%%writefile` does not make the folder it writes into (found by running this notebook: FileNotFoundError at the model cell), so the folder is made here
    code(`%pip install -q ${install.join(" ")}
import os
os.makedirs(${JSON.stringify(modelPath.replace(/\/[^/]*$/, ""))}, exist_ok=True)`, { tags: ["setup"] }),
    md("## The model\n\nThe layers as the canvas drew them, as an `nn.Module`. The names of its layers are the names on the canvas, and `state_dict()` keys are the design's parameters."),
    code(`%%writefile ${modelPath}\n${textOf(model.bytes).replace(/\r\n/g, "\n").replace(/\n$/, "")}`, { tags: ["model"] }),
    md(`## The project\n\nThe rest of the project folder (${(total / 1024).toFixed(0)} KB in all): the runner that trains, the configuration, ${carryData ? "and the data" : "without the data, which you give next"}. They are written as files, so what runs is what a person with the folder would run.`),
    code(
      [
        "import base64, pathlib",
        "",
        filesLiteral(entries),
        "",
        "for path, data in FILES.items():",
        "    target = pathlib.Path(path)",
        "    target.parent.mkdir(parents=True, exist_ok=True)",
        "    target.write_bytes(base64.b64decode(\"\".join(data)))",
        `print(len(FILES), "files written")`,
      ].join("\n"),
      { tags: ["project"] },
    ),
  ];
  if (!carryData) {
    cells.push(
      md("## The data\n\nThe data was too large to carry here. Put the project's `dlway/datasets` folder beside this notebook (upload it, or mount Drive and copy it), then run the next cell to check."),
      code(["import pathlib", `missing = [p for p in ${JSON.stringify(dataPaths)} if not pathlib.Path(p).exists()]`, 'print("missing:", missing) if missing else print("the data is there")'].join("\n")),
    );
  }
  cells.push(
    md("## Train\n\nThe runner trains with the settings the canvas had and writes its events, the weights and the run's record. The same seed gives the same weights on the same machine."),
    code(`!python ${python} --run ${run.path} --device auto`, { tags: ["train"] }),
    md("## The curves"),
    code(
      [
        "import json, matplotlib.pyplot as plt",
        `history = json.load(open("${run.path}/history.json"))["epochs"]`,
        "fig, axes = plt.subplots(1, 2, figsize=(10, 3.2))",
        'axes[0].plot([e["epoch"] for e in history], [e["loss"] for e in history], label="loss")',
        'if any("valLoss" in e for e in history): axes[0].plot([e["epoch"] for e in history if "valLoss" in e], [e["valLoss"] for e in history if "valLoss" in e], label="validation loss")',
        'axes[0].set_xlabel("epoch"); axes[0].legend()',
        'if any("accuracy" in e for e in history):',
        '    axes[1].plot([e["epoch"] for e in history if "accuracy" in e], [e["accuracy"] for e in history if "accuracy" in e], label="accuracy")',
        '    if any("valAccuracy" in e for e in history): axes[1].plot([e["epoch"] for e in history if "valAccuracy" in e], [e["valAccuracy"] for e in history if "valAccuracy" in e], label="validation accuracy")',
        '    axes[1].set_xlabel("epoch"); axes[1].legend()',
        "plt.tight_layout(); plt.show()",
      ].join("\n"),
    ),
    md("## The ONNX file\n\nThe runner writes `model.onnx` when the `onnx` package is installed. This cell runs it in ONNX Runtime and in PyTorch on the same rows and says how far apart the answers are. A small number is the point: the file is the model, free of PyTorch."),
    code(
      [
        "import json, numpy as np, onnxruntime as ort, torch, importlib.util, pathlib",
        `run = pathlib.Path("${run.path}")`,
        'onnx_path = run / "model.onnx"',
        "assert onnx_path.exists(), \"no model.onnx: the runner needs the onnx package (installed above) to write it\"",
        `spec = importlib.util.spec_from_file_location("model", "${modelPath}")`,
        "module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)",
        'ir = json.load(open("' + `${designFolder}/ir.json` + '"))',
        "model = module.Model()",
        'from safetensors.torch import load_file',
        'model.load_state_dict(load_file(str(run / "weights.safetensors")), strict=False)',
        "model.eval()",
        'shape = ir["input"]["shape"]',
        "x = np.random.default_rng(0).normal(size=(16, *shape)).astype(np.float32)",
        "with torch.no_grad(): expected = model(torch.from_numpy(x)).numpy()",
        'session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])',
        "got = session.run(None, {session.get_inputs()[0].name: x})[0]",
        'print("largest difference between PyTorch and ONNX Runtime:", float(np.abs(expected - got).max()))',
      ].join("\n"),
      { tags: ["onnx"] },
    ),
  );

  if (options.weights) {
    cells.push(
      md(`## The weights DLWAY trained\n\nThe model with the weights it was trained to in DLWAY, scored on the held-out rows, without training it again.${carryWeights ? "" : " They were too large to carry: put \`dlway_weights.safetensors\` beside this notebook first."}`),
      code(
        [
          "import sys, pathlib",
          "from safetensors.torch import load_file",
          `sys.path.insert(0, "${designFolder}/pytorch/runner")`,
          "import common",
          `ctx = common.open_context(pathlib.Path("${run.path}").resolve())`,
          "data = common.load_data(ctx)",
          "trained = common.load_model_class(ctx.design_dir)()",
          'trained.load_state_dict(load_file("dlway_weights.safetensors"))',
          'for split in ("test", "validation", "train"):',
          "    rows = common.rows_of(data, split)",
          "    if len(rows):",
          '        print(split, "rows:", common.evaluate(trained, ctx.ir, data.x[rows], data.y[rows], "cpu", ctx.ir["training"]["batchSize"]))',
          "        break",
        ].join("\n"),
        { tags: ["weights"] },
      ),
    );
  }

  cells.forEach((cell, index) => {
    cell.id = `cell-${index + 1}`;
  });
  const notebook: Notebook = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: { kernelspec: { display_name: "Python 3", language: "python", name: "python3" }, language_info: { name: "python" }, dlway: { irHash: built.irHash, design: options.title } },
    cells,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(notebook)).byteLength;
  return { ok: true, notebook, filename: `${built.designSlug}.ipynb`, bytes, leftOut };
}
