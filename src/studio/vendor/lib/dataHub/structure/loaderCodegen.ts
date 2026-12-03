// Loader code generation for the M2 sketch's own "loader codegen (PyTorch/tf.data/HF/pandas)"
// item — the last named piece of the directory-structure manager's original scope, and the
// natural close-the-loop feature on top of everything else this arc built: a user has already
// mapped roles, computed a split assignment, and (optionally) extracted a label column via the
// Manifest tab: this turns that mapping into real, runnable code for a training pipeline.
//
// Deliberately reads the EXPORTED MANIFEST CSV at runtime rather than re-deriving the tree
// structure (e.g. via torchvision.datasets.ImageFolder's own directory-scanning convention) —
// the Splits tab's "Random %" strategy in particular produces a split assignment that has no
// corresponding on-disk directory layout at all (a shuffled file can't literally live in a
// "train/" folder it was never moved into), so any loader honest about what this app actually
// computed has to read that computation back from the manifest, not re-guess it from paths. This
// also means the SAME four generators work for every role/split/label configuration the Structure
// Manager can produce, not just an ImageFolder-shaped special case.
//
// Pure string generation — no file I/O, no framework SDKs — mirrors lib/dataHub/transform/
// codegen/pandas.ts's own shape (a different codegen target, same idea: readable, idiomatic
// source text, not an executed pipeline).

export interface LoaderCodegenConfig {
  /** Used for class/variable naming — sanitized into a valid Python identifier. */
  datasetName: string;
  /** The CSV file name the manifest was (or will be) exported as — see manifest.ts. */
  manifestFileName: string;
  /** Column holding each row's file path, relative to wherever the dataset's files are actually
   *  stored on disk when a user runs this code — always "path" today (manifest.ts's own fixed
   *  column name), kept configurable here in case that ever changes. */
  pathColumn: string;
  /** Column holding the label/target value, or null for an unsupervised/inference-only loader
   *  (no label is read or returned). Any real manifest column works — an extracted column
   *  (e.g. "scene_id"), or even "role"/"split" themselves for degenerate cases. */
  labelColumn: string | null;
  /** Column holding the split assignment, or null when no split has been computed — every
   *  generator then produces a single, whole-dataset loader instead of one per split. */
  splitColumn: string | null;
  /** Distinct split values actually present (e.g. ["train","val"]) — ignored when splitColumn is
   *  null. Order is preserved in the generated code (matches Splits tab's own splitOrder). */
  splits: string[];
}

/** "street-scenes" -> "StreetScenes", "3d scans!" -> "Dataset3dScans" — a valid Python
 *  identifier/class name derived from a free-form dataset name. Falls back to a generic name
 *  rather than emitting invalid Python for a dataset name that's all punctuation. */
function toPythonClassName(name: string): string {
  const words = name.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  const pascal = words.map((w) => w[0].toUpperCase() + w.slice(1)).join("");
  const prefixed = /^[0-9]/.test(pascal) ? `Dataset${pascal}` : pascal;
  return prefixed || "CustomDataset";
}

function pyStr(s: string): string {
  return JSON.stringify(s); // Python and JS agree on double-quoted string escaping for this purpose
}

export function generatePandasLoader(config: LoaderCodegenConfig): string {
  const lines: string[] = [
    "import pandas as pd",
    "from pathlib import Path",
    "",
    '# Point this at the folder where this dataset\'s actual files were extracted/downloaded to:',
    "# every path in the manifest is relative to that root, not to this script's own location.",
    "ROOT_DIR = Path(\"./data\")",
    "",
    `manifest = pd.read_csv(${pyStr(config.manifestFileName)})`,
  ];
  if (config.splitColumn) {
    lines.push("");
    for (const split of config.splits) {
      const varName = `${split}_df`;
      lines.push(`${varName} = manifest[manifest[${pyStr(config.splitColumn)}] == ${pyStr(split)}].reset_index(drop=True)`);
    }
  }
  lines.push(
    "",
    "# Each row's real file path:",
    `# ROOT_DIR / row[${pyStr(config.pathColumn)}]`,
  );
  if (config.labelColumn) {
    lines.push(`# Label for that row: row[${pyStr(config.labelColumn)}]`);
  }
  return lines.join("\n") + "\n";
}

export function generatePyTorchLoader(config: LoaderCodegenConfig): string {
  const className = `${toPythonClassName(config.datasetName)}Dataset`;
  const lines: string[] = [
    "import pandas as pd",
    "from pathlib import Path",
    "from PIL import Image",
    "from torch.utils.data import Dataset, DataLoader",
    "from torchvision import transforms",
    "",
    "# A default transform is required here: DataLoader's default collate function can only",
    "# batch tensors/arrays/numbers, not raw PIL Images, pass a different transform to __init__",
    "# to customize preprocessing, but don't drop it to None or batching will fail. If images in",
    "# this dataset vary in size, add transforms.Resize((H, W)) here too, batching still fails",
    "# on same-sized tensors of different shapes even once they're all tensors.",
    "DEFAULT_TRANSFORM = transforms.ToTensor()",
    "",
    `class ${className}(Dataset):`,
    "    def __init__(self, manifest_csv, root_dir, split=None, transform=DEFAULT_TRANSFORM):",
    "        df = pd.read_csv(manifest_csv)",
  ];
  if (config.splitColumn) {
    lines.push(
      "        if split is not None:",
      `            df = df[df[${pyStr(config.splitColumn)}] == split]`,
    );
  }
  lines.push(
    "        self.df = df.reset_index(drop=True)",
    "        self.root_dir = Path(root_dir)",
    "        self.transform = transform",
    "",
    "    def __len__(self):",
    "        return len(self.df)",
    "",
    "    def __getitem__(self, idx):",
    "        row = self.df.iloc[idx]",
    `        image = Image.open(self.root_dir / row[${pyStr(config.pathColumn)}]).convert("RGB")`,
    "        if self.transform:",
    "            image = self.transform(image)",
  );
  if (config.labelColumn) {
    lines.push(`        label = row[${pyStr(config.labelColumn)}]`, "        return image, label");
  } else {
    lines.push("        return image");
  }
  lines.push("");
  if (config.splitColumn) {
    for (const split of config.splits) {
      lines.push(
        `${split}_dataset = ${className}(${pyStr(config.manifestFileName)}, "./data", split=${pyStr(split)})`,
        `${split}_loader = DataLoader(${split}_dataset, batch_size=32, shuffle=${split === config.splits[0] ? "True" : "False"})`,
      );
    }
  } else {
    lines.push(
      `dataset = ${className}(${pyStr(config.manifestFileName)}, "./data")`,
      "loader = DataLoader(dataset, batch_size=32, shuffle=True)",
    );
  }
  return lines.join("\n") + "\n";
}

/** Not executed against a real TensorFlow interpreter (unlike the pandas/PyTorch generators —
 *  tensorflow isn't installed in this environment and is a very heavy dependency to add just to
 *  verify a text-generation feature); written to match tf.data's own documented, stable API shape
 *  (tf.data.Dataset.from_tensor_slices + tf.io.read_file/decode_image, the standard pattern in
 *  TensorFlow's own image-loading guides) rather than executed and confirmed. Disclosed, not
 *  silently assumed equivalent to the other three. */
export function generateTfDataLoader(config: LoaderCodegenConfig): string {
  const lines: string[] = [
    "import pandas as pd",
    "import tensorflow as tf",
    "from pathlib import Path",
    "",
    "ROOT_DIR = Path(\"./data\")",
    `manifest = pd.read_csv(${pyStr(config.manifestFileName)})`,
    "",
    "def make_dataset(split=None, batch_size=32, shuffle=True):",
    "    df = manifest",
  ];
  if (config.splitColumn) {
    lines.push(
      "    if split is not None:",
      `        df = df[df[${pyStr(config.splitColumn)}] == split]`,
    );
  }
  lines.push(
    `    paths = [str(ROOT_DIR / p) for p in df[${pyStr(config.pathColumn)}]]`,
  );
  if (config.labelColumn) {
    lines.push(
      `    labels = df[${pyStr(config.labelColumn)}].tolist()`,
      "    ds = tf.data.Dataset.from_tensor_slices((paths, labels))",
      "    def load(path, label):",
      "        image = tf.io.read_file(path)",
      "        image = tf.io.decode_image(image, channels=3, expand_animations=False)",
      "        return image, label",
    );
  } else {
    lines.push(
      "    ds = tf.data.Dataset.from_tensor_slices(paths)",
      "    def load(path):",
      "        image = tf.io.read_file(path)",
      "        image = tf.io.decode_image(image, channels=3, expand_animations=False)",
      "        return image",
    );
  }
  lines.push(
    "    ds = ds.map(load, num_parallel_calls=tf.data.AUTOTUNE)",
    "    # If images in this dataset vary in size, add a resize here before batching, e.g.:",
    "    #   ds = ds.map(lambda img, *rest: (tf.image.resize(img, (224, 224)), *rest))",
    "    if shuffle:",
    "        ds = ds.shuffle(len(df))",
    "    return ds.batch(batch_size).prefetch(tf.data.AUTOTUNE)",
    "",
  );
  if (config.splitColumn) {
    for (const split of config.splits) {
      lines.push(`${split}_ds = make_dataset(split=${pyStr(split)}, shuffle=${split === config.splits[0] ? "True" : "False"})`);
    }
  } else {
    lines.push("dataset = make_dataset()");
  }
  return lines.join("\n") + "\n";
}

export function generateHuggingFaceLoader(config: LoaderCodegenConfig): string {
  const lines: string[] = [
    "import pandas as pd",
    "from pathlib import Path",
    "from datasets import Dataset, DatasetDict, Image as HfImage",
    "",
    "ROOT_DIR = Path(\"./data\")",
    `manifest = pd.read_csv(${pyStr(config.manifestFileName)})`,
    "",
    "def to_hf_dataset(df):",
    "    df = df.copy()",
    `    df["image"] = df[${pyStr(config.pathColumn)}].apply(lambda p: str(ROOT_DIR / p))`,
  ];
  const keepCols = config.labelColumn ? `["image", ${pyStr(config.labelColumn)}]` : `["image"]`;
  lines.push(
    `    ds = Dataset.from_pandas(df[${keepCols}], preserve_index=False)`,
    "    return ds.cast_column(\"image\", HfImage())",
    "",
  );
  if (config.splitColumn) {
    lines.push("dataset = DatasetDict({");
    for (const split of config.splits) {
      lines.push(`    ${pyStr(split)}: to_hf_dataset(manifest[manifest[${pyStr(config.splitColumn)}] == ${pyStr(split)}]),`);
    }
    lines.push("})");
  } else {
    lines.push("dataset = to_hf_dataset(manifest)");
  }
  return lines.join("\n") + "\n";
}
