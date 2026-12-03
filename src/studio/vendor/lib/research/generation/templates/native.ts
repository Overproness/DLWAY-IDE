// Deterministic runtime source. No provider credentials or execution tools enter these templates.
import { PYTHON_CANONICAL } from './canonical';
export const NATIVE_RUNTIME = String.raw`import argparse, csv, hashlib, json, math, os, random, sys, time
from pathlib import Path
import numpy as np
import torch
from torch import nn
from jsonschema import validate
from .model import Model
from . import dlway_oom

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "DLWAY_RESEARCH_EVENT "

${PYTHON_CANONICAL}

def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()

def atomic_json(path, value):
    path = Path(path); path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, indent=2, allow_nan=False), encoding="utf-8")
    os.replace(temporary, path)

def emit(run, kind, **payload):
    run["sequence"] = run.get("sequence", 0) + 1
    event = {"schemaVersion": 1, "runId": run["id"], "sequence": run["sequence"], "type": kind, **payload}
    print(PREFIX + json.dumps(event, allow_nan=False), flush=True)

def load_config(path):
    document = json.loads(Path(path).read_text(encoding="utf-8"))
    validate(document["values"], json.loads((ROOT / "configs/schema.json").read_text(encoding="utf-8")))
    c = document["values"]
    assert c["validationFraction"] + c["testFraction"] < 1, "Split fractions leave no training data"
    assert document["mode"] in ("smoke", "full")
    assert c["precision"] == "float32", "Only float32 is supported"
    assert not c["device"] == "cuda" or torch.cuda.is_available(), "CUDA is unavailable"
    print("Resolved configuration: " + json.dumps(c, sort_keys=True), flush=True)
    return document

def seed_runtime(c):
    random.seed(c["seed"]); np.random.seed(c["seed"]); torch.manual_seed(c["seed"])
    torch.set_num_threads(c["threads"])
    torch.use_deterministic_algorithms(c["deterministic"])
    if torch.cuda.is_available(): torch.cuda.manual_seed_all(c["seed"])

def file_sha(path):
    state = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""): state.update(block)
    return state.hexdigest()

def fetch_source(source):
    """The benchmark's files at their pinned revision, downloaded once and checked against the hashes the source lists."""
    import urllib.request
    base = os.environ.get("DLWAY_DATASET_BASE", "https://huggingface.co")
    cache = Path(os.environ.get("DLWAY_DATASET_CACHE", str(Path.home() / ".dlway-research" / "datasets"))) / (source["id"] + "@" + source["revision"][:12])
    cache.mkdir(parents=True, exist_ok=True)
    paths = []
    for item in source["files"]:
        target = cache / Path(item["path"]).name
        if not target.exists() or file_sha(target) != item["sha256"]:
            url = base + "/datasets/" + source["repo"] + "/resolve/" + source["revision"] + "/" + item["path"]
            print("Downloading " + url, flush=True)
            partial = target.with_suffix(".part")
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "dlway-research"}), timeout=120) as response, open(partial, "wb") as handle:
                for block in iter(lambda: response.read(1 << 20), b""): handle.write(block)
            if file_sha(partial) != item["sha256"]:
                partial.unlink()
                raise ValueError("A downloaded file differs from the pinned one: " + item["path"])
            os.replace(partial, target)
        paths.append((item["split"], target))
    return paths

def load_source(doc):
    """A registry benchmark: its official test set, and a validation share of each class of its training pictures drawn with the run's seed."""
    import io
    import pyarrow.parquet as pq
    from PIL import Image
    c = doc["values"]; shape = doc["architecture"]["inputShape"]
    source = json.loads((ROOT / "configs/dataset-source.json").read_text(encoding="utf-8"))
    assert source["id"] == c["datasetSource"], "Regenerate the project for this dataset source"
    channels = shape[0] if doc["architecture"]["layout"] == "NCHW" else shape[2]
    images, targets, parts = [], [], []
    for split, path in fetch_source(source):
        table = pq.read_table(path, columns=[source["columns"]["image"], source["columns"]["label"]])
        for picture in table.column(source["columns"]["image"]).to_pylist():
            array = np.asarray(Image.open(io.BytesIO(picture["bytes"])).convert("L" if channels == 1 else "RGB"), dtype="float32") / 255.0
            if array.ndim == 2: array = array[..., None]
            if doc["architecture"]["layout"] == "NCHW": array = array.transpose(2, 0, 1)
            assert list(array.shape) == shape, "The benchmark's pictures are not the model's input size"
            images.append(array)
        values = table.column(source["columns"]["label"]).to_pylist()
        targets.extend(values); parts.extend([split] * len(values))
    for split in ("train", "test"):
        found = parts.count(split)
        assert found == source["split"][split], "The source holds " + str(found) + " " + split + " pictures, not " + str(source["split"][split])
    x = np.stack(images); y = np.array(targets, dtype="int64")
    classes = list(c["classOrder"]) or list(source["classNames"])
    rng = np.random.default_rng(c["seed"])
    for label in range(len(source["classNames"])):
        group = np.where((y == label) & (np.array(parts) == "train"))[0]
        rng.shuffle(group)
        for index in group[:max(1, round(len(group) * c["validationFraction"]))]: parts[index] = "validation"
    return x, y, classes, parts, digest({"source": source["id"], "revision": source["revision"], "files": [item["sha256"] for item in source["files"]]})

def load_data(doc):
    c = doc["values"]; shape = doc["architecture"]["inputShape"]
    classification = "classification" in doc["task"]
    classes = list(c["classOrder"])
    if doc["mode"] == "smoke":
        rng = np.random.default_rng(c["seed"])
        x = rng.normal(size=(96, *shape)).astype("float32")
        outputs = doc["outputSize"]
        if classification:
            classes = [str(i) for i in range(outputs)]
            y = np.arange(96) % outputs
            x.reshape(96, -1)[:, 0] += y.astype("float32") * 0.4
        else: y = (x.reshape(96, -1)[:, 0] * 0.7 + 0.1).astype("float32")
        labels = None
        source_hash = digest({"fixture": "native-numpy-synthetic-v1", "seed": c["seed"], "shape": shape, "outputs": outputs, "features": hashlib.sha256(x.tobytes()).hexdigest(), "targets": hashlib.sha256(y.tobytes()).hexdigest()})
    elif c.get("datasetSource"):
        x, y, classes, labels, source_hash = load_source(doc)
    else:
        assert c["dataPath"], "Bind a dataset path for a full run; synthetic data is smoke-only"
        path = Path(c["dataPath"])
        assert not str(path).startswith(("blob:", "archive:", "opfs:")), "Use a portable filesystem path"
        if doc["task"] == "image_classification":
            from PIL import Image
            assert classes, "Set the ordered class vocabulary"
            images, targets, labels = [], [], []
            for split in ("train", "validation", "test"):
                for class_index, name in enumerate(classes):
                    folder = path / split / name
                    assert folder.is_dir(), "Expected data/<split>/<class> image folders"
                    for image_path in sorted(folder.iterdir()):
                        if not image_path.is_file(): continue
                        array = np.asarray(Image.open(image_path).convert("L" if (shape[0] if doc["architecture"]["layout"] == "NCHW" else shape[2]) == 1 else "RGB"), dtype="float32") / 255.0
                        if array.ndim == 2: array = array[..., None]
                        if doc["architecture"]["layout"] == "NCHW": array = array.transpose(2, 0, 1)
                        assert list(array.shape) == shape, "Image dimensions differ; resize explicitly before binding"
                        images.append(array); targets.append(class_index); labels.append(split)
            x = np.stack(images); y = np.array(targets)
            source_hash = digest({"pixels": hashlib.sha256(x.tobytes()).hexdigest(), "targets": y.tolist(), "splits": labels})
        else:
            assert c["features"], "Select numeric feature columns"
            with path.open(newline="", encoding="utf-8") as handle: rows = list(csv.DictReader(handle))
            assert rows, "Dataset is empty"
            assert len(c["features"]) == shape[0], "Feature count differs from model input"
            x = np.array([[float(row[column]) for column in c["features"]] for row in rows], dtype="float32")
            if classification:
                assert classes, "Set class order; vocabulary must not be inferred from test labels"
                y = np.array([classes.index(row[c["label"]]) for row in rows])
            else: y = np.array([float(row[c["label"]]) for row in rows], dtype="float32")
            labels = [row[c["splitColumn"]] for row in rows] if c["splitColumn"] else None
            source_hash = hashlib.sha256(path.read_bytes()).hexdigest()
    assert np.isfinite(x).all() and np.isfinite(y).all(), "Nonfinite or missing inputs/targets"
    assert classification is False or len(classes) == doc["outputSize"], "Class vocabulary differs from model head"
    splits = {name: [] for name in ("train", "validation", "test")}
    if labels is not None:
        for index, label in enumerate(labels):
            assert label in splits, "Split labels must be train, validation, test"
            splits[label].append(index)
    else:
        rng = np.random.default_rng(c["seed"])
        groups = [np.where(y == index)[0] for index in range(len(classes))] if classification else [np.arange(len(y))]
        for group in groups:
            rng.shuffle(group); ntest = max(1, round(len(group) * c["testFraction"])); nval = max(1, round(len(group) * c["validationFraction"]))
            splits["test"].extend(group[:ntest].tolist()); splits["validation"].extend(group[ntest:ntest+nval].tolist()); splits["train"].extend(group[ntest+nval:].tolist())
    assert all(splits.values()), "Every split must contain observations"
    for key in splits: splits[key] = sorted(splits[key])
    return x, y, classes, splits, digest({"source": source_hash, "splits": splits})

def fit_preprocessing(x, train_indices, normalization, layout="NCHW", channel_mean="", channel_std=""):
    if normalization == "none": return {"mean": np.zeros(x.shape[1:]).tolist(), "scale": np.ones(x.shape[1:]).tolist()}
    train = x[train_indices]
    if normalization == "pixel_mean": return {"mean": train.mean(axis=0).tolist(), "scale": np.ones(x.shape[1:]).tolist()}
    if normalization == "per_channel":
        axis = 1 if layout == "NCHW" else train.ndim - 1
        others = tuple(i for i in range(train.ndim) if i != axis)
        shape = [1] * (train.ndim - 1); shape[axis - 1] = train.shape[axis]
        def given(text): return np.array([float(part) for part in str(text).split(",")]) if str(text).strip() else None
        mean = given(channel_mean); mean = train.mean(axis=others) if mean is None else mean
        scale = given(channel_std); scale = train.std(axis=others) if scale is None else scale
        scale = np.where(scale == 0, 1, scale)
        return {"mean": np.broadcast_to(mean.reshape(shape), x.shape[1:]).tolist(), "scale": np.broadcast_to(scale.reshape(shape), x.shape[1:]).tolist()}
    mean = train.mean(axis=0); scale = train.std(axis=0); scale[scale == 0] = 1
    return {"mean": mean.tolist(), "scale": scale.tolist()}

def transform(x, preprocessing):
    return ((x - np.asarray(preprocessing["mean"], dtype="float32")) / np.asarray(preprocessing["scale"], dtype="float32")).astype("float32")

def augment_images(images, c, layout, rng):
    """Training pictures only: shift by up to augmentCrop pixels (zeros filling in) and mirror half of them, as pad-and-crop and a horizontal flip do."""
    batch = images if layout == "NCHW" else images.transpose(0, 3, 1, 2)
    n, _, height, width = batch.shape; pad = int(c.get("augmentCrop", 0)); out = np.zeros_like(batch)
    for i in range(n):
        dy = int(rng.integers(-pad, pad + 1)) if pad else 0; dx = int(rng.integers(-pad, pad + 1)) if pad else 0
        out[i, :, max(0, -dy):height - max(0, dy), max(0, -dx):width - max(0, dx)] = batch[i, :, max(0, dy):height + min(0, dy), max(0, dx):width + min(0, dx)]
        if c.get("augmentFlip") and rng.random() < 0.5: out[i] = out[i, :, :, ::-1].copy()
    return out if layout == "NCHW" else out.transpose(0, 2, 3, 1)

def make_optimizer(model, c):
    if c["optimizer"] == "adam": return torch.optim.Adam(model.parameters(), lr=c["learningRate"], betas=(c["beta1"], c["beta2"]), eps=c["epsilon"], weight_decay=c["weightDecay"], amsgrad=False)
    return torch.optim.SGD(model.parameters(), lr=c["learningRate"], momentum=c["momentum"], weight_decay=c["weightDecay"], dampening=0, nesterov=False)

def model_loss(doc):
    if "classification" in doc["task"]:
        assert doc["architecture"]["output"] == "logits", "PyTorch classification requires logits"
        return nn.CrossEntropyLoss(reduction="mean", label_smoothing=0.0)
    return nn.MSELoss(reduction="mean")

def loss_value(loss, output, targets, classification):
    return loss(output, targets.long()) if classification else loss(output.reshape(-1), targets.float())

def metric_def(name, averaging="none", split="test", unit="fraction"):
    return {"name": name, "definition": {"accuracy": "Correct predictions / full split size", "mse": "Mean squared error", "mae": "Mean absolute error", "macro_f1": "F1 averaged over the complete declared class vocabulary"}.get(name, name), "unit": unit, "split": split, "averaging": averaging, "direction": "lower" if name in ("loss", "mse", "mae") else "higher"}

def artifact(run, path, kind):
    data = path.read_bytes(); entry = {"path": path.relative_to(ROOT).as_posix(), "hash": hashlib.sha256(data).hexdigest(), "size": len(data), "kind": kind, "location": "export", "blobHash": None}
    run["artifacts"] = [a for a in run["artifacts"] if a["path"] != entry["path"]] + [entry]
    emit(run, "artifact_written", artifact=entry)

def clean_run(run):
    return {key: value for key, value in run.items() if key not in ("sequence", "cursor", "document", "completedEpochs", "initialWeights", "trainingComplete", "bestLoss", "staleEpochs")}

def make_scheduler(optimizer, c):
    kind = c["scheduler"]
    if kind == "step": return torch.optim.lr_scheduler.StepLR(optimizer, step_size=c["scheduleStep"], gamma=c["scheduleGamma"])
    if kind == "multistep": return torch.optim.lr_scheduler.MultiStepLR(optimizer, milestones=[int(part) for part in str(c["scheduleMilestones"]).replace(" ", "").split(",") if part], gamma=c["scheduleGamma"])
    if kind == "cosine": return torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=c["epochs"], eta_min=c["scheduleMinimum"])
    return None

def save_checkpoint(model, optimizer, scheduler, doc, preprocessing, epoch, generator, folder, guard_state=None):
    path = folder / "checkpoint.pt"; temporary = path.with_suffix(".tmp")
    torch.save({"model": model.state_dict(), "optimizer": optimizer.state_dict(), "scheduler": scheduler.state_dict() if scheduler else None, "document": doc, "preprocessing": preprocessing, "epoch": epoch, "rng": torch.get_rng_state(), "cudaRng": torch.cuda.get_rng_state_all() if torch.cuda.is_available() else [], "samplerRng": generator.get_state(), "guard": guard_state}, temporary)
    os.replace(temporary, path)
    return path

def train(argv=None):
    parser = argparse.ArgumentParser(); parser.add_argument("--config", default="configs/effective.json"); parser.add_argument("--run-id", required=True); parser.add_argument("--resume", action="store_true"); parser.add_argument("--segment-epochs", type=int, default=0)
    args = parser.parse_args(argv)
    assert args.run_id and all(ch.isalnum() or ch in "_-" for ch in args.run_id), "Unsafe run ID"
    doc = load_config(ROOT / args.config); c = doc["values"]; seed_runtime(c)
    folder = ROOT / "runs" / args.run_id; manifest_path = folder / "run.json"
    if manifest_path.exists() and not args.resume: raise ValueError("Run exists; use a fresh run ID or --resume for an incomplete run")
    x, y, classes, splits, data_hash = load_data(doc)
    preprocessing = fit_preprocessing(x, splits["train"], c["normalization"], doc["architecture"]["layout"], c.get("channelMean", ""), c.get("channelStd", ""))
    device = torch.device(c["device"]); model = Model(c).to(device); optimizer = make_optimizer(model, c)
    scheduler = make_scheduler(optimizer, c)
    loss = model_loss(doc); generator = torch.Generator().manual_seed(c["seed"]); start_epoch = 0
    generation = json.loads((ROOT / ".dlway/research/generation.json").read_text())
    code_files = {str(path.relative_to(ROOT).as_posix()): path.read_text(encoding="utf-8") for path in ROOT.rglob("*") if path.is_file() and path.suffix in (".py", ".mjs") and not any(part in (".venv", "runs", "__pycache__") for part in path.parts)}
    spec = json.loads((ROOT / "research/spec.json").read_text())
    run = {"schemaVersion": 1, "id": args.run_id, "projectId": spec["projectId"], "sessionId": spec["sessionId"], "experimentId": doc["experimentId"], "generationId": generation["id"], "specHash": doc["specHash"], "configHash": digest(c), "codeHash": digest(code_files), "dataHash": data_hash, "config": c, "mode": doc["mode"], "runtime": "native-pytorch", "environment": {"python": sys.version.split()[0], "torch": torch.__version__, "numpy": np.__version__, "device": str(device), "deterministic": str(bool(c["deterministic"])).lower(), **({"gpu": torch.cuda.get_device_name(0), "cuda": str(torch.version.cuda)} if device.type == "cuda" else {})}, "status": "running", "history": [], "metrics": [], "classes": classes, "confusion": [], "predictions": [], "artifacts": [], "checks": [], "diagnostic": None, "startedAt": int(time.time()*1000), "finishedAt": None, "sequence": 0}
    initial = {key: value.detach().clone() for key, value in model.named_parameters()}
    if args.resume:
        previous = json.loads(manifest_path.read_text()); assert previous["status"] != "completed", "Completed runs are immutable"
        assert all(previous[key] == run[key] for key in ("configHash", "codeHash", "dataHash", "specHash")), "Resume fingerprint mismatch"
        checkpoint = torch.load(folder / "checkpoint.pt", map_location=device, weights_only=True)
        model.load_state_dict(checkpoint["model"]); optimizer.load_state_dict(checkpoint["optimizer"])
        if scheduler: scheduler.load_state_dict(checkpoint["scheduler"])
        torch.set_rng_state(checkpoint["rng"].cpu()); generator.set_state(checkpoint["samplerRng"].cpu()); start_epoch = checkpoint["epoch"] + 1; run = previous
        if torch.cuda.is_available() and checkpoint.get("cudaRng"): torch.cuda.set_rng_state_all([state.cpu() for state in checkpoint["cudaRng"]])
        initial = {key: value.detach().clone() for key, value in model.named_parameters()}
    folder.mkdir(parents=True, exist_ok=True); atomic_json(folder / "config.json", doc); atomic_json(folder / "preprocessing.json", preprocessing)
    atomic_json(manifest_path, run); emit(run, "run_started", configHash=run["configHash"])
    features = torch.tensor(transform(x, preprocessing), dtype=torch.float32, device=device)
    augmented = x.ndim == 4 and bool(c.get("augmentFlip") or c.get("augmentCrop", 0) > 0); epoch_features = features
    targets = torch.tensor(y, device=device); classification = "classification" in doc["task"]
    model.eval()
    with torch.no_grad(): assert list(model(features[:2]).shape) == [2, doc["outputSize"]], "Model output shape mismatch"
    run["checks"].append({"name": "model_contract", "passed": True, "detail": "Forward output shape verified"})
    # If the GPU runs out of memory, the same optimizer step is redone in smaller pieces of the same batch (src/dlway_oom.py): the update is the one it would have been.
    policy_name = c.get("oomRecovery", "same-numbers"); amp = {"dtype": None}
    def on_guard_event(event):
        payload = {key: value for key, value in event.items() if key != "kind"}
        if event["kind"] in ("oom", "recovery"):
            run["recoveries"] = (run.get("recoveries", []) + [{"kind": event["kind"], **payload}])[-400:]
            atomic_json(manifest_path, run)  # at once: a restart (exit code 3) comes back to the manifest, and must find what was said before it
        emit(run, event["kind"].replace("-", "_"), **payload)
    def checkpointing_on(): model.dlway_checkpointing = True
    def precision_on(name):
        if device.type != "cuda" or not torch.cuda.is_bf16_supported(): return None
        amp["dtype"] = torch.bfloat16; return "bf16"
    guard = dlway_oom.OomGuard(on_guard_event, effective_batch=c["batchSize"] * c["accumulationSteps"], micro_batch=c["batchSize"],
        policy={"enabled": policy_name != "off", "precision": "allowed" if policy_name == "allow-precision-change" else "never"},
        hooks={"checkpointing": checkpointing_on, "precision": precision_on, "can_restart": lambda: (folder / "checkpoint.pt").exists()}, state_path=str(folder / "oom_state.json"))
    if args.resume: guard.load_state_dict(dlway_oom.OomGuard.load_state_file(str(folder / "oom_state.json")) or (checkpoint.get("guard") if checkpoint else None))
    def run_micro(rows, weight):
        chosen = rows.to(device)
        with torch.autocast(device_type=device.type, dtype=amp["dtype"], enabled=amp["dtype"] is not None):
            output = model(epoch_features[chosen]); value = loss_value(loss, output, targets[chosen], classification)
        assert torch.isfinite(value), "Nonfinite loss"
        (value * weight).backward()
        return value.item() * len(chosen)
    def optimizer_step():
        assert all(p.grad is None or torch.isfinite(p.grad).all() for p in model.parameters()), "Nonfinite gradients"
        if c["gradientClip"] > 0: torch.nn.utils.clip_grad_norm_(model.parameters(), c["gradientClip"])
        optimizer.step()
    print("Parameters: " + str(sum(p.numel() for p in model.parameters())), flush=True)
    best = run.get("bestLoss", float("inf")); stale = run.get("staleEpochs", 0)
    end_epoch = min(c["epochs"], start_epoch + args.segment_epochs) if args.segment_epochs else c["epochs"]
    try:
        for epoch in range(start_epoch, end_epoch):
            model.train(); indices = torch.tensor(splits["train"], dtype=torch.long)
            if augmented:
                # Drawn from the seed and the epoch, so a resumed run trains on the same pictures it would have.
                varied = x.copy(); varied[splits["train"]] = augment_images(x[splits["train"]], c, doc["architecture"]["layout"], np.random.default_rng([c["seed"], epoch]))
                epoch_features = torch.tensor(transform(varied, preprocessing), dtype=torch.float32, device=device)
            if c["shuffle"]: indices = indices[torch.randperm(len(indices), generator=generator)]
            total = 0.0; seen = len(indices); optimizer.zero_grad(set_to_none=True)
            group_size = c["batchSize"] * c["accumulationSteps"]
            for begin in range(0, len(indices), group_size):
                total += guard.step(indices[begin:begin+group_size], run_micro, zero_grad=lambda: optimizer.zero_grad(set_to_none=True), optimizer_step=optimizer_step)
            optimizer.zero_grad(set_to_none=True)
            model.eval()
            with torch.no_grad():
                vi = torch.tensor(splits["validation"], dtype=torch.long, device=device)
                validation_loss = loss_value(loss, model(features[vi]), targets[vi], classification).item()
            for split, observed in (("train", total/seen), ("validation", validation_loss)):
                observation = {"epoch": epoch+1, "split": split, "metric": "loss", "value": observed, "unit": "value"}; run["history"].append(observation); emit(run, "epoch_metric", observation=observation)
            if scheduler: scheduler.step()
            checkpoint_path = save_checkpoint(model, optimizer, scheduler, doc, preprocessing, epoch, generator, folder, guard.state_dict())
            if validation_loss < best:
                best = validation_loss; stale = 0
                if c["checkpointSelection"] == "best_validation": (folder / "best.pt").write_bytes(checkpoint_path.read_bytes())
            else: stale += 1
            run["completedEpochs"] = epoch+1; run["bestLoss"] = best; run["staleEpochs"] = stale; atomic_json(manifest_path, run)
            if c["earlyStoppingPatience"] and stale >= c["earlyStoppingPatience"]: break
        changed = any(not torch.equal(initial[key], value.detach()) for key, value in model.named_parameters() if key in initial)
        assert changed, "No trainable weights changed"
        run["checks"].append({"name": "training", "passed": True, "detail": "Finite gradients/loss and changed trainable weights"})
        recovered = [event for event in run.get("recoveries", []) if event["kind"] == "recovery"]
        if recovered:
            changed_numbers = any(event.get("changesNumbers") for event in recovered)
            run["finalTraining"] = guard.settings()
            run["checks"] = [check for check in run["checks"] if check["name"] != "oom_recovery"] + [{"name": "oom_recovery", "passed": True, "detail": ("Recovered from running out of GPU memory " + str(len(recovered)) + " time(s); " + ("the numbers changed (precision)." if changed_numbers else "the same effective batch, so the same updates (up to floating-point summation order)."))}]
        artifact(run, folder / "checkpoint.pt", "checkpoint")
        if end_epoch < c["epochs"] and not (c["earlyStoppingPatience"] and stale >= c["earlyStoppingPatience"]):
            atomic_json(manifest_path, run); emit(run, "segment_completed", nextEpoch=end_epoch); return clean_run(run)
        run["trainingComplete"] = True; run["status"] = "running"; atomic_json(manifest_path, run); emit(run, "checkpoint_saved", path="runs/"+args.run_id+"/checkpoint.pt")
        return clean_run(run)
    except Exception as error:
        run["status"] = "failed"; run["diagnostic"] = str(error); atomic_json(manifest_path, run); emit(run, "run_failed", message=str(error)); raise

def evaluate(argv=None):
    parser = argparse.ArgumentParser(); parser.add_argument("--run-id", required=True); parser.add_argument("--split", choices=("test", "validation"), default=None)
    args = parser.parse_args(argv); assert all(ch.isalnum() or ch in "_-" for ch in args.run_id)
    folder = ROOT / "runs" / args.run_id; run = json.loads((folder / "run.json").read_text())
    assert run["status"] != "completed", "Completed runs are immutable; use a separate evaluation run"
    assert run.get("trainingComplete"), "Training is incomplete; resume before evaluation"
    doc = json.loads((folder / "config.json").read_text()); c = doc["values"]; seed_runtime(c)
    x, y, classes, splits, data_hash = load_data(doc); assert data_hash == run["dataHash"], "Dataset changed since training"
    split = args.split or c["evaluationSplit"]; checkpoint_path = folder / ("best.pt" if c["checkpointSelection"] == "best_validation" else "checkpoint.pt")
    saved = torch.load(checkpoint_path, map_location="cpu", weights_only=True)
    artifact(run, checkpoint_path, "evaluated_checkpoint")
    assert saved["document"] == doc, "Checkpoint/config identity mismatch"
    model = Model(c); model.load_state_dict(saved["model"]); model.eval()
    indices = splits[split]; x_eval = torch.tensor(transform(x[indices], saved["preprocessing"]), dtype=torch.float32)
    with torch.no_grad(): output = model(x_eval); reloaded = Model(c); reloaded.load_state_dict(saved["model"]); reloaded.eval(); assert torch.allclose(output, reloaded(x_eval), atol=1e-6, rtol=1e-5)
    run["checks"].append({"name": "checkpoint_roundtrip", "passed": True, "detail": "Fresh-context predictions agree within atol=1e-6,rtol=1e-5"})
    if "classification" in doc["task"]:
        scores = output.softmax(dim=-1).numpy(); predicted = scores.argmax(axis=-1); actual = y[indices].astype(int)
        matrix = np.zeros((len(classes), len(classes)), dtype=int)
        for a,p in zip(actual, predicted): matrix[a,p] += 1
        run["confusion"] = matrix.tolist(); accuracy = float((actual == predicted).mean())
        denominator = matrix.sum(axis=0) + matrix.sum(axis=1)
        per_class_f1 = np.divide(2*matrix.diagonal(), denominator, out=np.zeros(len(classes), dtype=float), where=denominator>0)
        averaging = c["averaging"]; f1 = accuracy if averaging == "micro" else float(np.average(per_class_f1, weights=matrix.sum(axis=1))) if averaging == "weighted" else float(per_class_f1.mean())
        run["metrics"] = [{"metric": metric_def("accuracy", "none", split), "value": accuracy}, {"metric": metric_def(averaging+"_f1", averaging, split), "value": f1}]
        run["predictions"] = [{"rowId": str(index), "actual": int(a), "predicted": int(p), "scores": score.tolist()} for index,a,p,score in zip(indices,actual,predicted,scores)]
    else:
        actual = y[indices]; predicted = output.numpy().reshape(-1)
        run["metrics"] = [{"metric": metric_def("mse", "none", split, "value"), "value": float(np.mean((actual-predicted)**2))}, {"metric": metric_def("mae", "none", split, "value"), "value": float(np.mean(np.abs(actual-predicted)))}]
        run["predictions"] = [{"rowId": str(index), "actual": float(a), "predicted": float(p), "scores": []} for index,a,p in zip(indices,actual,predicted)]
    atomic_json(folder / "predictions.json", run["predictions"]); artifact(run, folder / "predictions.json", "predictions")
    atomic_json(folder / "metrics.json", run["metrics"]); artifact(run, folder / "metrics.json", "metrics")
    atomic_json(folder / "history.json", run["history"]); artifact(run, folder / "history.json", "history")
    run["checks"].append({"name": "evaluation", "passed": True, "detail": "Full held-out split; evaluation mode and no gradient updates"})
    run["status"] = "completed"; run["finishedAt"] = int(time.time()*1000)
    atomic_json(folder / "status.json", run); atomic_json(folder / "run.json", clean_run(run))
    for observation in run["metrics"]: emit(run, "evaluation_metric", observation=observation)
    emit(run, "run_completed", manifest="runs/"+args.run_id+"/run.json")
    return clean_run(run)

def predict(argv=None):
    parser = argparse.ArgumentParser(); parser.add_argument("--run-id", required=True); parser.add_argument("--input", required=True); parser.add_argument("--output", required=True)
    args = parser.parse_args(argv); assert all(ch.isalnum() or ch in "_-" for ch in args.run_id)
    folder = ROOT / "runs" / args.run_id
    doc = json.loads((folder / "config.json").read_text())
    saved = torch.load(folder / ("best.pt" if doc["values"]["checkpointSelection"] == "best_validation" else "checkpoint.pt"), map_location="cpu", weights_only=True)
    c = saved["document"]["values"]; model = Model(c); model.load_state_dict(saved["model"]); model.eval()
    values = np.asarray(json.loads(Path(args.input).read_text()), dtype="float32")
    assert np.isfinite(values).all() and list(values.shape[1:]) == saved["document"]["architecture"]["inputShape"]
    with torch.no_grad(): result = model(torch.tensor(transform(values, saved["preprocessing"]))).numpy().tolist()
    atomic_json(Path(args.output), {"outputs": result, "classes": c["classOrder"], "outputType": saved["document"]["architecture"]["output"]})
`;

export const NATIVE_PLOTS = String.raw`import argparse, json
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

def main():
    parser = argparse.ArgumentParser(); parser.add_argument("--run-id", required=True); args = parser.parse_args()
    assert all(ch.isalnum() or ch in "_-" for ch in args.run_id)
    root = Path(__file__).resolve().parent; folder = root / "runs" / args.run_id
    run = json.loads((folder / "run.json").read_text()); figures = json.loads((root / "figures/specs.json").read_text())
    output = folder / "figures"; output.mkdir(exist_ok=True); states = []
    for figure in figures:
        if not figure["included"]: continue
        if not figure["supported"] or run["experimentId"] not in figure["experimentIds"] or run["status"] != "completed":
            states.append({"figureId": figure["id"], "state": "unsupported" if not figure["supported"] else "waiting_for_artifacts"}); continue
        if figure["kind"] != "learning_curve" and not any(metric["metric"]["split"] == figure["metric"]["split"] for metric in run["metrics"]):
            states.append({"figureId": figure["id"], "state": "incomparable_split"}); continue
        kind = figure["kind"]; fig, ax = plt.subplots(figsize=(7, 4)); state = "ready"
        if kind == "learning_curve":
            points = [row for row in run["history"] if row["metric"] == figure["metric"]["name"] and row["unit"] == figure["metric"]["unit"]]
            if not points: state = "waiting_for_artifacts"
            for split in sorted(set(row["split"] for row in points)):
                epochs = sorted(set(row["epoch"] for row in points))
                values = {row["epoch"]: row["value"] for row in points if row["split"] == split}
                ax.plot(epochs, [values.get(epoch, np.nan) for epoch in epochs], label=split)
            if points: ax.legend()
        elif kind == "confusion_matrix" and run["confusion"]:
            matrix = np.array(run["confusion"], dtype=float); normalization = figure["normalization"]
            if normalization != "none":
                total = matrix.sum(axis=1, keepdims=True) if normalization == "row" else matrix.sum(axis=0, keepdims=True) if normalization == "column" else matrix.sum()
                matrix = np.divide(matrix, total, out=np.full_like(matrix, np.nan), where=total!=0)
            image = ax.imshow(matrix, vmin=0, vmax=1 if normalization != "none" else max(1, np.nanmax(matrix)), interpolation="nearest"); fig.colorbar(image, ax=ax)
            ax.set_xticks(range(len(run["classes"])), run["classes"], rotation=45); ax.set_yticks(range(len(run["classes"])), run["classes"])
            for i in range(len(matrix)):
                for j in range(len(matrix)): ax.text(j, i, "undefined" if np.isnan(matrix[i,j]) else str(round(matrix[i,j], 3)), ha="center", va="center", fontsize=7)
        elif kind in ("roc", "pr"):
            positive = figure.get("positiveClass")
            if positive not in run["classes"] or figure["metric"]["averaging"] != "none": state = "positive_class_required"
            elif not run["predictions"] or any(len(row["scores"]) != len(run["classes"]) for row in run["predictions"]): state = "scores_required"
            else:
                index = run["classes"].index(positive); rows = sorted(run["predictions"], key=lambda row: -row["scores"][index])
                positives = sum(row["actual"] == index for row in rows); negatives = len(rows)-positives
                if not positives or not negatives: state = "undefined_denominator"
                else:
                    xs, ys = [0.0], [0.0 if kind == "roc" else 1.0]; tp = fp = start = 0; area = 0.0
                    while start < len(rows):
                        end = start+1
                        while end < len(rows) and rows[end]["scores"][index] == rows[start]["scores"][index]: end += 1
                        for row in rows[start:end]:
                            if row["actual"] == index: tp += 1
                            else: fp += 1
                        x = fp/negatives if kind == "roc" else tp/positives; y = tp/positives if kind == "roc" else tp/(tp+fp)
                        area += (x-xs[-1])*((y+ys[-1])/2 if kind == "roc" else y); xs.append(x); ys.append(y); start = end
                    if kind == "roc": ax.plot(xs, ys, label="AUC="+str(round(area,5)))
                    else: ax.step(xs, ys, where="pre", label="AP="+str(round(area,5)))
                    ax.set_xlim(0,1); ax.set_ylim(0,1); ax.legend()
        elif kind in ("regression_scatter", "residuals") and run["predictions"] and not run["classes"]:
            actual = [row["actual"] for row in run["predictions"]]; predicted = [row["predicted"] for row in run["predictions"]]
            ax.scatter(actual, predicted if kind == "regression_scatter" else [a-p for a,p in zip(actual,predicted)], s=12)
        elif kind == "method_comparison":
            metric = next((m for m in run["metrics"] if all(m["metric"][key] == figure["metric"][key] for key in ("name", "split", "unit", "averaging"))), None)
            if metric and len(figure["experimentIds"]) == 1: ax.bar(["This run"], [metric["value"]])
            else: state = "missing_runs"
        else: state = "unsupported" if not figure["supported"] else "waiting_for_artifacts"
        states.append({"figureId": figure["id"], "state": state})
        if state == "ready":
            ax.set_title(figure["title"]); ax.set_xlabel(figure["xLabel"]); ax.set_ylabel(figure["yLabel"]); fig.tight_layout()
            import hashlib
            name = hashlib.sha256(figure["id"].encode()).hexdigest()[:16]
            fig.savefig(output / (name+".png"), dpi=140); fig.savefig(output / (name+".svg"))
        plt.close(fig)
    (output / "status.json").write_text(json.dumps(states, indent=2))
    (output / "source-data.json").write_text(json.dumps({"run": run, "figures": figures}, indent=2))
    import hashlib
    artifacts = [{"path": path.relative_to(root).as_posix(), "hash": hashlib.sha256(path.read_bytes()).hexdigest(), "size": path.stat().st_size, "kind": "figure_" + path.suffix[1:], "location": "export", "blobHash": None} for path in sorted(output.iterdir()) if path.is_file() and path.name != "artifacts.json"]
    (output / "artifacts.json").write_text(json.dumps({"runId": run["id"], "specHash": run["specHash"], "configHash": run["configHash"], "artifacts": artifacts}, indent=2))
if __name__ == "__main__": main()
`;
