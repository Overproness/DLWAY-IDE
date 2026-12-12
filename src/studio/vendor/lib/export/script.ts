// A design as one PyTorch script (M6, §3.2): a person can read it from top to bottom and run it with nothing from DLWAY. It is made from the portable project the Builder already
// exports: the model class is the same PyTorch lowering, and the loss, the optimizers (TensorFlow.js's RMSProp included), the seeding and the evaluation are the runner's own functions,
// copied in as text, so the script trains what the runner trains (held to it by __tests__/export/script.test.ts).

import type { BuiltProject } from "@/lib/portable/export";
import { RUNNER_FILES } from "@/lib/portable/runner/files.generated";
import { HOLD_OUT_FRACTION } from "@/lib/portable/data/split";

/** `blob` is set on a file the engine wrote to the browser's disk (a table too big for the page): its `bytes` are empty and a download streams it into the zip. */
export type ScriptResult = { ok: true; filename: string; script: string; files: { path: string; bytes: Uint8Array; blob?: Blob }[] } | { ok: false; reason: string };

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** One top-level function or class of a Python file, as written. */
export function pythonBlock(source: string, name: string): string {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`def ${name}(`) || line.startsWith(`class ${name}(`) || line.startsWith(`class ${name}:`));
  if (start < 0) throw new Error(`The runner has no ${name} to put in the script.`);
  let end = start + 1;
  while (end < lines.length && (lines[end] === "" || /^[\s)]/.test(lines[end]))) end++;
  return lines.slice(start, end).join("\n").replace(/\n+$/, "");
}

/** model.py without its own header and imports, which the script has at the top. */
function modelSection(modelPy: string): string {
  const body = modelPy.replace(/^"""[\s\S]*?"""\n/, "");
  return body
    .split("\n")
    .filter((line) => !/^(import torch|import torch\.nn\.functional as F|from torch import nn)$/.test(line))
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "");
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** `weights` are a trained run's (lib/export/trainedWeights.ts): they travel beside the script, which loads them with --weights. */
export function buildScript(built: BuiltProject, options: { title: string; weights?: Uint8Array }): ScriptResult {
  const folder = `dlway/designs/${built.designSlug}`;
  const file = (path: string) => built.files.find((f) => f.path === path);
  const model = file(`${folder}/pytorch/model.py`);
  const irFile = file(`${folder}/ir.json`);
  if (!model || !irFile) return { ok: false, reason: "This design is not portable, so there is no PyTorch model to put in a script." };
  const ir = JSON.parse(decoder.decode(irFile.bytes)) as { input: { shape: number[] }; output: { kind: string }; training: Record<string, unknown>; data: { task: string; features: unknown; target: string; classes: string[] } };
  const pictures = !Array.isArray(ir.data.features) && !!(ir.data.features as { image?: unknown } | null)?.image;
  const table = pictures ? "labels.parquet" : "data.parquet";
  const inPage = built.files.find((f) => f.path.startsWith(`dlway/datasets/${built.datasetSlug}/`) && f.path.endsWith(`/${table}`));
  const onDisk = inPage ? undefined : built.references.find((r) => r.blob && r.path.startsWith(`dlway/datasets/${built.datasetSlug}/`) && r.path.endsWith(`/${table}`));
  const data: { path: string; bytes: Uint8Array; blob?: Blob } | undefined = inPage ?? (onDisk ? { path: onDisk.path, bytes: new Uint8Array(0), blob: onDisk.blob } : undefined);
  if ((!Array.isArray(ir.data.features) && !pictures) || !data) return { ok: false, reason: "The single-file script reads a table or a folder of pictures, and this data is neither. Export the project zip instead." };
  const features = pictures ? [] : (ir.data.features as string[]);
  // The pictures stay where the table says they are, relative to it.
  const versionFolder = data.path.slice(0, -table.length);
  const imageFiles = pictures ? built.files.filter((f) => f.path.startsWith(versionFolder) && f.path !== data.path && !f.path.endsWith("/manifest.json")).map((f) => ({ path: f.path.slice(versionFolder.length), bytes: f.bytes })) : [];
  const common = RUNNER_FILES["common.py"];
  const filename = `${built.designSlug.replace(/[^a-z0-9_]+/g, "_")}_train.py`;
  // The rows held out are picked by the seed the person set in Training settings (42 when none), as the export itself picks them, not by the seed the runner trains with.
  const graphFile = file(`${folder}/graph.json`);
  const chosen = graphFile ? (JSON.parse(decoder.decode(graphFile.bytes)) as { training?: { seed?: unknown } }).training?.seed : undefined;
  // A design trained with X-ray on gets the runner's probe too, behind --xray.
  const xray = graphFile ? (JSON.parse(decoder.decode(graphFile.bytes)) as { training?: { xray?: unknown } }).training?.xray === true : false;
  const ops = (JSON.parse(decoder.decode(irFile.bytes)) as { ops?: unknown[] }).ops ?? [];
  const holdOutSeed = Number.isInteger(Number(chosen)) && chosen !== "" && chosen !== null && chosen !== undefined ? Number(chosen) : 42;
  const manifest = built.files.find((f) => f.path.startsWith(`dlway/datasets/${built.datasetSlug}/`) && f.path.endsWith("/manifest.json"));
  const dataInfo = manifest ? (JSON.parse(decoder.decode(manifest.bytes)) as { contentHash: string; rows: number }) : null;

  const design = { input: ir.input, output: ir.output, training: ir.training, data: { task: ir.data.task, features: pictures ? ir.data.features : features, target: ir.data.target, classes: ir.data.classes }, ...(xray ? { ops } : {}) };
  const safeTitle = options.title.replace(/"""/g, "'''").replace(/\\/g, "/");

  const script = `"""${safeTitle}: a PyTorch training script written by DLWAY from this design.

Design (ir.json): ${built.irHash}
${dataInfo ? `Data: ${dataInfo.rows} rows, ${dataInfo.contentHash}\n` : ""}
    pip install -r requirements.txt
    python ${filename} [--data ${table}] [--epochs ${Number(ir.training.epochs)}] [--device auto|cpu|cuda|mps] [--weights weights.safetensors] [--out out]

It reads ${pictures ? "the pictures named in the path column (relative to the data file)" : `${features.length} feature column${features.length === 1 ? "" : "s"}`} and the target "${ir.data.target.replace(/"/g, "'")}" from --data (Parquet or CSV). A "__split" column says which rows
train, validate and test, exactly as the Studio split them; otherwise a "split" column (train/val/test) is used; otherwise ${Math.round(HOLD_OUT_FRACTION * 100)}% is held out
for validation, drawn from every class with the same generator as the Model Builder.
"""
import argparse
import csv
import json
import math
import random
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

# ─── The design ──────────────────────────────────────────────────────────────────────────────────

IR = json.loads(r"""
${json(design)}
""")
HOLD_OUT_SEED = ${holdOutSeed}


class Fail(Exception):
    def __init__(self, code, message, exit_code=2):
        super().__init__(message)
        self.code = code


# ─── The model ───────────────────────────────────────────────────────────────────────────────────

${modelSection(decoder.decode(model.bytes))}


# ─── Repeatability ───────────────────────────────────────────────────────────────────────────────

${pythonBlock(common, "seed_everything")}


${pythonBlock(common, "select_device")}


# ─── The data ────────────────────────────────────────────────────────────────────────────────────


def as_number(value):
    """A cell as the browser reads it: Number(value) || 0."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    return number if math.isfinite(number) else 0.0


def read_columns(path):
    path = Path(path)
    if path.suffix.lower() in (".parquet", ".pq"):
        import pyarrow.parquet as pq

        table = pq.read_table(path)
        return {name: table.column(name).to_pylist() for name in table.column_names}
    with open(path, newline="", encoding="utf-8-sig") as handle:
        rows = list(csv.DictReader(handle))
    return {name: [row[name] for row in rows] for name in (rows[0].keys() if rows else [])}


def held_out(labels, fraction=${HOLD_OUT_FRACTION}, seed=HOLD_OUT_SEED):
    """The rows the Model Builder holds out for validation (mulberry32, drawn from every class)."""
    mask = 0xFFFFFFFF
    state = [seed & mask]

    def rand():
        state[0] = (state[0] + 0x6D2B79F5) & mask
        s = state[0]
        t = ((s ^ (s >> 15)) * (1 | s)) & mask
        t = ((t + (((t ^ (t >> 7)) * (61 | t)) & mask)) & mask) ^ t
        return ((t ^ (t >> 14)) & mask) / 4294967296

    groups = {}
    for index, label in enumerate(labels):
        groups.setdefault(label, []).append(index)
    held = set()
    for indices in groups.values():
        if len(indices) < 2:
            continue
        for i in range(len(indices) - 1, 0, -1):
            j = int(rand() * (i + 1))
            indices[i], indices[j] = indices[j], indices[i]
        count = min(len(indices) - 1, max(1, int(math.floor(len(indices) * fraction + 0.5))))
        held.update(indices[:count])
    return held


def splits_of(columns, rows, labels):
    if "__split" in columns:
        return np.array([str(v) for v in columns["__split"]])
    named = [str(v) for v in columns["split"]] if "split" in columns else ["train"] * rows
    # a fixed width, or numpy sizes the strings to the longest there is and cuts "validation" short when every row starts as "train"
    split = np.array(["train" if v == "train" else "validation" if v == "val" else "test" if v == "test" else "excluded" for v in named], dtype="<U10")
    if "validation" not in split:
        train = [i for i in range(rows) if split[i] == "train"]
        classification = IR["data"]["task"] != "regression"
        held = held_out([labels[i] if classification else "" for i in train])
        for position, index in enumerate(train):
            if position in held:
                split[index] = "validation"
    return split


${pictures ? `${pythonBlock(common, "resize_bilinear")}\n\n\n${pythonBlock(common, "load_image")}\n\n\n` : ""}def load_data(path):
    data, columns = IR["data"], read_columns(path)
    missing = [name for name in ${pictures ? `["path", data["target"]]` : `data["features"] + [data["target"]]`} if name not in columns]
    if missing:
        raise Fail("DATA_INVALID", "The data has no column %s" % ", ".join(repr(m) for m in missing))
    rows = len(columns[data["target"]])
${pictures ? `    folder = Path(path).resolve().parent\n    height, width, channels = data["features"]["image"]["shape"]\n    x = np.stack([load_image(folder / str(p), height, width, channels) for p in columns["path"]]).astype("float32")\n` : `    x = np.stack([np.array([as_number(v) for v in columns[name]], dtype="float64") for name in data["features"]], axis=1).astype("float32")\n    x = x.reshape([rows] + list(IR["input"]["shape"]))\n`}    if data["task"] == "regression":
        labels = None
        y = np.array([as_number(v) for v in columns[data["target"]]], dtype="float32").reshape(-1, 1)
    else:
        labels = [str(v) for v in columns[data["target"]]]
        index = {name: i for i, name in enumerate(data["classes"])}
        unknown = sorted({label for label in labels if label not in index})
        if unknown:
            raise Fail("DATA_INVALID", "The data has class %r, which the design does not list" % unknown[0])
        encoded = np.array([index[label] for label in labels], dtype="int64")
        y = encoded.astype("float32").reshape(-1, 1) if data["task"] == "binary" else encoded
    return x, y, splits_of(columns, rows, labels if labels is not None else [""] * rows)


# ─── Loss, accuracy, optimizer ───────────────────────────────────────────────────────────────────

EPSILON = 1e-7  # TensorFlow.js clips probabilities to [1e-7, 1 - 1e-7] before taking logs


${pythonBlock(common, "loss_function")}


${pythonBlock(common, "correct_count")}


${pythonBlock(common, "_tf_rmsprop")}


${pythonBlock(common, "make_optimizer")}


${pythonBlock(common, "evaluate")}


${xray ? `# ─── X-ray ───────────────────────────────────────────────────────────────────────────────────────\n# What each layer does, measured after each epoch in evaluation mode (--xray): training is unchanged.\n\n${RUNNER_FILES["dlway_xray.py"].replace(/^"""[\s\S]*?"""\n/, "").replace(/^import math\n/m, "")}\n\n` : ""}# ─── Explanations ────────────────────────────────────────────────────────────────────────────────
# With --explain N: Kernel SHAP of held-out rows, or integrated gradients and Grad-CAM of held-out pictures, with Captum.

${RUNNER_FILES["dlway_explain.py"].replace(/^"""[\s\S]*?"""\n/, "")}

# ─── Training ────────────────────────────────────────────────────────────────────────────────────


def train(model, x, y, split, device, epochs${xray ? ", probe_into=None" : ""}):
    training = IR["training"]
    rows = np.nonzero(split == "train")[0]
    validation = np.nonzero(split == "validation")[0]
    if len(rows) == 0:
        raise Fail("DATA_INVALID", "No row of the data is marked train")
    optimizer = make_optimizer(IR, model.parameters())
    loss_fn = loss_function(IR)
    classification = IR["data"]["task"] != "regression"
    generator = torch.Generator().manual_seed(training["seed"])
    batch = training["batchSize"]
    x_train, y_train = x[rows], y[rows]
    monitor = (training.get("earlyStopping") or {}).get("monitor")
    best, wait, history = None, 0, []
    for epoch in range(epochs):
        model.train()
        order = torch.randperm(len(rows), generator=generator).numpy() if training["shuffle"] else np.arange(len(rows))
        total, right, seen = 0.0, 0, 0
        for start in range(0, len(order), batch):
            index = order[start : start + batch]
            xb = torch.from_numpy(x_train[index]).to(device)
            yb = torch.from_numpy(y_train[index]).to(device)
            optimizer.zero_grad()
            output = model(xb)
            loss = loss_fn(output, yb)
            if not torch.isfinite(loss):
                raise Fail("NON_FINITE_LOSS", "The loss became %s: try a smaller learning rate." % loss.item())
            loss.backward()
            optimizer.step()
            total += float(loss.item()) * len(index)
            right += correct_count(IR, output.detach(), yb)
            seen += len(index)
        entry = {"epoch": epoch + 1, "loss": total / max(seen, 1)}
        if classification:
            entry["accuracy"] = right / max(seen, 1)
        if len(validation):
            measured = evaluate(model, IR, x[validation], y[validation], device, batch)
            entry["valLoss"] = measured["loss"]
            if classification:
                entry["valAccuracy"] = measured["accuracy"]
        history.append(entry)
${xray ? `        if probe_into is not None:\n            if probe_into.get("xray") is None:\n                chosen = validation if len(validation) else rows\n                probe_into["xray"] = Xray(model, IR, x[chosen], y[chosen], loss_fn, device)\n                probe_into["frames"] = []\n            frame = probe_into["xray"].probe(epoch + 1, steps=(len(rows) + batch - 1) // batch)\n            if frame:\n                probe_into["frames"].append(frame)\n` : ""}        names = {"loss": "loss", "accuracy": "acc", "valLoss": "val_loss", "valAccuracy": "val_acc"}
        print("Epoch %d: %s" % (entry["epoch"], " ".join("%s=%.4f" % (names[k], entry[k]) for k in names if k in entry)), flush=True)
        if monitor:
            watched = {"loss": entry["loss"], "val_loss": entry.get("valLoss"), "accuracy": entry.get("accuracy"), "val_accuracy": entry.get("valAccuracy")}[monitor]
            if watched is not None:
                better = best is None or (watched > best if monitor.endswith("accuracy") else watched < best)
                best, wait = (watched, 0) if better else (best, wait + 1)
                if wait >= training["earlyStopping"]["patience"]:
                    print("Early stopping: %s did not improve for %d epochs" % (monitor, wait))
                    break
    return history


# ─── Evaluation ──────────────────────────────────────────────────────────────────────────────────


def report(model, x, y, split, device):
    """The held-out rows: the test rows when there are any, else the validation rows."""
    rows = np.nonzero(split == "test")[0]
    name = "test"
    if len(rows) == 0:
        rows, name = np.nonzero(split == "validation")[0], "validation"
    if len(rows) == 0:
        print("No rows were held out, so there is nothing to evaluate.")
        return {}
    outputs = predict(model, x[rows], device)
    task = IR["data"]["task"]
    if task == "regression":
        actual, predicted = y[rows].reshape(-1), outputs.reshape(-1)
        error = predicted - actual
        total = float(((actual - actual.mean()) ** 2).sum())
        result = {"rmse": float(np.sqrt((error ** 2).mean())), "mae": float(np.abs(error).mean()), "r2": 1 - float((error ** 2).sum()) / total if total > 0 else None}
    else:
        classes = IR["data"]["classes"]
        actual = y[rows].reshape(-1).astype(int)
        predicted = (outputs.reshape(-1) > 0.5).astype(int) if task == "binary" else outputs.argmax(axis=1)
        confusion = np.zeros((len(classes), len(classes)), dtype=int)
        for a, p in zip(actual, predicted):
            confusion[a, p] += 1
        support = confusion.sum(axis=0) + confusion.sum(axis=1)
        f1 = np.divide(2 * confusion.diagonal(), support, out=np.zeros(len(classes)), where=support > 0)
        result = {"accuracy": float((actual == predicted).mean()), "macroF1": float(f1.mean()), "confusion": confusion.tolist(), "classes": classes}
    print("%s (%d rows): %s" % (name, len(rows), json.dumps(result)))
    return result


def predict(model, rows, device):
    """The model's outputs for rows shaped like the training data: probabilities for a classification, the value for a regression."""
    model.eval()
    batch = IR["training"]["batchSize"]
    outputs = []
    with torch.no_grad():
        for start in range(0, len(rows), batch):
            outputs.append(model(torch.from_numpy(np.asarray(rows[start : start + batch], dtype="float32")).to(device)).cpu().numpy())
    return np.concatenate(outputs)


# ─── Export ──────────────────────────────────────────────────────────────────────────────────────


def export(model, sample, out, device):
    out.mkdir(parents=True, exist_ok=True)
    torch.save(model.state_dict(), out / "model.pt")
    print("Saved %s" % (out / "model.pt"))
    try:
        from safetensors.torch import save_file

        save_file({k: v.detach().cpu().contiguous() for k, v in model.state_dict().items()}, str(out / "weights.safetensors"))
        print("Saved %s" % (out / "weights.safetensors"))
    except ImportError:
        pass
    try:
        import onnx  # noqa: F401
    except ImportError:
        print("onnx is not installed, so no ONNX file was written (pip install onnx onnxruntime).")
        return
    model.eval()
    path = str(out / "model.onnx")
    names = {"input_names": ["input"], "output_names": ["output"], "dynamic_axes": {"input": {0: "batch"}, "output": {0: "batch"}}, "opset_version": 17}
    example = torch.from_numpy(sample[:1]).to(device)
    try:
        torch.onnx.export(model, example, path, dynamo=False, **names)
    except TypeError:
        torch.onnx.export(model, example, path, **names)
    print("Saved %s" % path)
    try:
        import onnxruntime as ort
    except ImportError:
        return
    batch = sample[:32]
    with torch.no_grad():
        expected = model(torch.from_numpy(batch).to(device)).cpu().numpy()
    session = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    got = session.run(None, {"input": batch})[0]
    difference = float(np.max(np.abs(got - expected) - 1e-3 * np.abs(expected)))
    print("ONNX Runtime agrees with PyTorch: %s (largest difference %.2e)" % ("yes" if difference <= 1e-4 else "NO", float(np.abs(got - expected).max())))


# ─── Main ────────────────────────────────────────────────────────────────────────────────────────


def main(argv=None):
    here = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", default=str(here / "${table}"))
    parser.add_argument("--epochs", type=int, default=IR["training"]["epochs"])
    parser.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda", "mps"])
    parser.add_argument("--weights", help="a weights.safetensors to start from")
    parser.add_argument("--out", default=str(here / "out"))
    parser.add_argument("--explain", type=int, default=0, metavar="N", help="explain N held-out rows or pictures with Captum, in out/explanations.json")
${xray ? `    parser.add_argument("--xray", action="store_true", help="record what each layer does after every epoch, in out/xray.json")\n` : ""}    args = parser.parse_args(argv)
    try:
        device = select_device(args.device)
        seed_everything(IR["training"]["seed"])
        x, y, split = load_data(args.data)
        model = Model().to(device)
        if args.weights:
            from safetensors.torch import load_file

            try:
                model.load_state_dict({k: v.to(device) for k, v in load_file(args.weights).items()})
            except RuntimeError as error:
                raise Fail("WEIGHTS_MISMATCH", "%s does not fit this model: %s" % (args.weights, error))
        print("%s on %s: %d training rows" % (type(model).__name__, device, int((split == "train").sum())))
${xray ? `        probes = {} if args.xray else None\n        history = train(model, x, y, split, device, args.epochs, probes) if args.epochs > 0 else []\n        if probes and probes.get("frames"):\n            Path(args.out).mkdir(parents=True, exist_ok=True)\n            (Path(args.out) / "xray.json").write_text(json.dumps(probes["frames"]), encoding="utf-8")\n` : `        history = train(model, x, y, split, device, args.epochs) if args.epochs > 0 else []\n`}        result = report(model, x, y, split, device)
        out = Path(args.out)
        export(model, x[np.nonzero(split != "excluded")[0]], out, device)
        (out / "results.json").write_text(json.dumps({"history": history, "heldOut": result}, indent=2), encoding="utf-8")
        if args.explain > 0:
            held = np.nonzero(split == "test")[0]
            if len(held) == 0:
                held = np.nonzero(split == "validation")[0]
            chosen = held[: args.explain]
            try:
                record = explain_run(model, IR, x[np.nonzero(split == "train")[0][:5000]], x[chosen], chosen, device, args.explain)
                (out / "explanations.json").write_text(json.dumps(record), encoding="utf-8")
            except ImportError:
                print("Explanations need Captum: pip install captum")
        return 0
    except Fail as error:
        print("%s: %s" % (error.code, error), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
`;

  const requirements = ["torch>=2.3,<3  # install the build for your GPU (https://pytorch.org/get-started/locally/)", "numpy>=1.26", "pyarrow>=15", "safetensors>=0.4", ...(pictures ? ["pillow>=10"] : []), "# optional: an ONNX file, checked against PyTorch", "# onnx>=1.16", "# onnxruntime>=1.18", ""].join("\n");
  const trained = options.weights
    ? `\n## The trained weights\n\n\`weights.safetensors\` holds the weights the model was trained to in DLWAY. To score the held-out rows with them, or write ONNX from them, without training:\n\n\`\`\`sh\npython ${filename} --weights weights.safetensors --epochs 0\n\`\`\`\n\nTo train on from them, leave out \`--epochs 0\`.\n`
    : "";
  const readme = `# ${options.title}\n\nOne PyTorch script, written by DLWAY from the design: \`${filename}\`. Its data is \`${table}\` beside it${pictures ? ", with the pictures it names" : ""}.\n\n\`\`\`sh\npip install -r requirements.txt\npython ${filename}\n\`\`\`\n\nIt writes \`out/model.pt\`, \`out/weights.safetensors\`, \`out/results.json\` and, with \`onnx\` installed, \`out/model.onnx\` checked against PyTorch.\n${trained}`;

  return {
    ok: true,
    filename,
    script,
    files: [
      { path: filename, bytes: encoder.encode(script) },
      { path: table, bytes: data.bytes, ...(data.blob ? { blob: data.blob } : {}) },
      ...imageFiles,
      { path: "requirements.txt", bytes: encoder.encode(requirements) },
      { path: "README.md", bytes: encoder.encode(readme) },
      ...(options.weights ? [{ path: "weights.safetensors", bytes: options.weights }] : []),
    ],
  };
}
