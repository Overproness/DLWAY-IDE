// Native Python code generation for Model Builder's remote-Jupyter target.
//
// This intentionally does not translate generated JavaScript. The graph is the shared source
// of truth: the browser target lowers it to TF.js, while this target lowers the same nodes to
// TensorFlow/Keras (neural graphs) or scikit-learn (classical graphs). That keeps both outputs
// inspectable and avoids trying to emulate browser-only globals inside a Python kernel.

import type { BuilderNodeData, Connection, SharedDataset } from "./BuilderCanvas";
import { CLASSICAL_ALGORITHM_TYPES, isClassicalGraph } from "./classicalCodeGenerator";
import { isFrozen, WEIGHTED_LAYER_TYPES } from "./layerRegistry";
import { layerName } from "./startingWeights";
import {
  collectOutputHeads,
  computeLabelValues,
  resolveFeatureHeaders,
  poolStride,
  tfBatchNormMomentum,
  topoSort,
  type GenerateTFJSCodeOptions,
} from "./tfCodeGenerator";

export interface GeneratedPythonModel {
  code: string;
  filename: "generated_model.py";
  requirements: string;
  requirementsFilename: "requirements-remote.txt";
}

const BASE_REQUIREMENTS = ["numpy>=1.26", "pandas>=2.1", "scikit-learn>=1.4", "joblib>=1.3", "pyarrow>=15"];

function pyString(value: unknown): string {
  return JSON.stringify(String(value ?? ""));
}

function number(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null) return fallback;
  return value === true || value === "true";
}

function identifier(value: string, fallback: string): string {
  const clean = value.replace(/[^a-zA-Z0-9_]/g, "_").replace(/^\d/, "_$&");
  return clean || fallback;
}

function tuple(raw: unknown, fallback: number[]): string {
  const values = shapeValues(raw, fallback);
  return `(${values.join(", ")}${values.length === 1 ? "," : ""})`;
}

function shapeValues(raw: unknown, fallback: number[]): number[] {
  const values = String(raw ?? "")
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((value) => Number.isFinite(value) && value > 0)
    .map((value) => Math.floor(value));
  return values.length > 0 ? values : fallback;
}

function activation(value: unknown): string | null {
  const name = String(value ?? "none");
  if (name === "none") return null;
  if (name === "leaky_relu") return "leaky_relu";
  return name;
}

function initializer(value: unknown): string {
  const names: Record<string, string> = {
    glorotUniform: "glorot_uniform",
    glorotNormal: "glorot_normal",
    heUniform: "he_uniform",
    heNormal: "he_normal",
    leCunUniform: "lecun_uniform",
    leCunNormal: "lecun_normal",
    randomNormal: "random_normal",
    randomUniform: "random_uniform",
    zeros: "zeros",
    ones: "ones",
    orthogonal: "orthogonal",
  };
  return names[String(value)] ?? "glorot_uniform";
}

function incoming(connections: Connection[], nodeId: string): Connection[] {
  return connections
    .filter((connection) => connection.toNode === nodeId)
    .sort((a, b) => a.toPort - b.toPort);
}

/** A recurrent node as the browser builds it (tfLayers in tfCodeGenerator.ts): Num Layers of them in a row, each but the last passing its steps on, each
 *  wrapped in Bidirectional when that is set. Written as one nested expression so it stays a single assignment in the model. */
function recurrentStack(node: BuilderNodeData, input: string): string {
  const c = node.config;
  const count = Math.max(1, Math.min(16, Math.floor(number(c.num_layers, 1))));
  const bidirectional = node.type !== "simple_rnn" && String(c.bidirectional) === "true";
  let expression = input;
  for (let step = 0; step < count; step++) {
    const returnSequences = step < count - 1 ? true : String(c.return_sequences) === "true";
    const flag = `return_sequences=${returnSequences ? "True" : "False"}`;
    const inner =
      node.type === "lstm" ? `layers.LSTM(${number(c.hidden_size, 128)}, dropout=${number(c.dropout, 0)}, ${flag})` : node.type === "gru" ? `layers.GRU(${number(c.hidden_size, 128)}, ${flag})` : `layers.SimpleRNN(${number(c.hidden_size, 64)}, ${flag})`;
    expression = `${bidirectional ? `layers.Bidirectional(${inner}, merge_mode="concat")` : inner}(${expression})`;
  }
  return expression;
}

function kerasLayerCore(node: BuilderNodeData, inputs: string[]): string {
  const c = node.config;
  const x = inputs[0] ?? "model_input";
  const y = inputs[1] ?? x;
  const act = activation(c.activation);
  const commonActivation = act ? `, activation=${pyString(act)}` : "";
  const kernelInit = `, kernel_initializer=${pyString(initializer(c.kernelInitializer))}`;
  const biasInit = `, bias_initializer=${pyString(initializer(c.biasInitializer ?? "zeros"))}`;
  const padding = pyString(c.padding ?? "valid");

  switch (node.type) {
    case "dense":
      return `layers.Dense(${number(c.units, 128)}, use_bias=${bool(c.use_bias, true) ? "True" : "False"}${commonActivation}${kernelInit}${biasInit})(${x})`;
    case "embedding":
      return `layers.Embedding(${number(c.num_embeddings, 10000)}, ${number(c.embedding_dim, 256)}, embeddings_initializer=${pyString(initializer(c.embeddingsInitializer))})(${x})`;
    case "flatten": return `layers.Flatten()(${x})`;
    case "reshape": return `layers.Reshape(${tuple(c.shape, [-1])})(${x})`;
    case "permute": {
      const dims = String(c.dims ?? "1").split(",").map((part) => Number(part.trim())).filter((part) => Number.isFinite(part) && part !== 0);
      return `layers.Permute((${(dims.length > 0 ? dims : [1]).join(", ")}${dims.length === 1 ? "," : ""}))(${x})`;
    }
    case "repeat_vector": return `layers.RepeatVector(${number(c.n, 32)})(${x})`;
    case "conv1d": return `layers.Conv1D(${number(c.out_channels, 64)}, ${number(c.kernel_size, 3)}, strides=${number(c.stride, 1)}, padding=${padding}${commonActivation}${kernelInit}${biasInit})(${x})`;
    case "conv2d": return `layers.Conv2D(${number(c.out_channels, 32)}, ${number(c.kernel_size, 3)}, strides=${number(c.stride, 1)}, padding=${padding}${commonActivation}${kernelInit}${biasInit})(${x})`;
    case "conv3d": return `layers.Conv3D(${number(c.out_channels, 32)}, ${number(c.kernel_size, 3)}, strides=${number(c.stride, 1)}, padding=${padding}${commonActivation}${kernelInit}${biasInit})(${x})`;
    case "depthwise_conv2d": return `layers.DepthwiseConv2D(${number(c.kernel_size, 3)}, strides=${number(c.stride, 1)}, padding=${padding}, depthwise_initializer=${pyString(initializer(c.depthwiseInitializer))}, bias_initializer=${pyString(initializer(c.biasInitializer ?? "zeros"))})(${x})`;
    case "separable_conv2d": return `layers.SeparableConv2D(${number(c.out_channels, 64)}, ${number(c.kernel_size, 3)}, strides=${number(c.stride, 1)}, padding=${padding}${commonActivation})(${x})`;
    case "conv2d_transpose": return `layers.Conv2DTranspose(${number(c.out_channels, 64)}, ${number(c.kernel_size, 3)}, strides=${number(c.stride, 2)}, padding=${padding}${commonActivation})(${x})`;
    case "conv1d_transpose": return `layers.Conv1DTranspose(${number(c.out_channels, 64)}, ${number(c.kernel_size, 3)}, strides=${number(c.stride, 2)}, padding="same"${commonActivation})(${x})`;
    case "lstm":
    case "gru":
    case "simple_rnn": return recurrentStack(node, x);
    case "bidirectional": {
      const layer = String(c.rnn_type) === "gru" ? "GRU" : "LSTM";
      return `layers.Bidirectional(layers.${layer}(${number(c.hidden_size, 128)}))(${x})`;
    }
    case "time_distributed": return `layers.TimeDistributed(layers.Dense(${number(c.units, 64)}))(${x})`;
    case "multi_head_attention":
    case "self_attention": return `layers.MultiHeadAttention(num_heads=${number(c.num_heads, 4)}, key_dim=max(1, ${number(c.embed_dim, 256)} // ${number(c.num_heads, 4)}), output_shape=${number(c.embed_dim, 256)}, dropout=${number(c.dropout, 0)})(${x}, ${x})`;
    case "cross_attention": return `layers.MultiHeadAttention(num_heads=${number(c.num_heads, 8)}, key_dim=max(1, ${number(c.embed_dim, 512)} // ${number(c.num_heads, 8)}))(${x}, ${y})`;
    case "positional_encoding": return `SinusoidalPositionEncoding(${number(c.max_len, 512)}, ${number(c.d_model, 512)})(${x})`;
    case "transformer_encoder": return `TransformerEncoderBlock(${number(c.d_model, 512)}, ${number(c.nhead, 8)}, ${number(c.dim_feedforward, 2048)}, ${number(c.dropout, 0.1)})(${x})`;
    case "transformer_decoder": return `TransformerDecoderBlock(${number(c.d_model, 512)}, ${number(c.nhead, 8)}, ${number(c.dim_feedforward, 2048)}, ${number(c.dropout, 0.1)})(${x}, ${y})`;
    case "feed_forward": return `keras.Sequential([layers.Dense(${number(c.d_ff, 2048)}, activation=${pyString(activation(c.activation) ?? "gelu")}), layers.Dropout(${number(c.dropout, 0.1)}), layers.Dense(${number(c.d_model, 512)})])(${x})`;
    case "batch_norm": return `layers.BatchNormalization(momentum=${tfBatchNormMomentum(c.momentum)})(${x})`;
    case "layer_norm": return `layers.LayerNormalization()(${x})`;
    case "group_norm": return `layers.GroupNormalization(groups=${number(c.num_groups, 8)})(${x})`;
    case "instance_norm": return `layers.GroupNormalization(groups=-1)(${x})`;
    case "rms_norm": return `RMSNorm()(${x})`;
    case "dropout": return `layers.Dropout(${number(c.p, 0.5)})(${x})`;
    case "spatial_dropout1d": return `layers.SpatialDropout1D(${number(c.p, 0.2)})(${x})`;
    case "spatial_dropout2d": return `layers.SpatialDropout2D(${number(c.p, 0.2)})(${x})`;
    case "alpha_dropout": return `layers.AlphaDropout(${number(c.p, 0.1)})(${x})`;
    case "max_pool1d": return `layers.MaxPooling1D(${number(c.kernel_size, 2)}, strides=${poolStride(c)})(${x})`;
    case "max_pool2d": return `layers.MaxPooling2D(${number(c.kernel_size, 2)}, strides=${poolStride(c)})(${x})`;
    case "avg_pool1d": return `layers.AveragePooling1D(${number(c.kernel_size, 2)}, strides=${poolStride(c)})(${x})`;
    case "avg_pool2d": return `layers.AveragePooling2D(${number(c.kernel_size, 2)}, strides=${poolStride(c)})(${x})`;
    case "global_avg_pool2d": return `layers.GlobalAveragePooling2D()(${x})`;
    case "global_max_pool2d": return `layers.GlobalMaxPooling2D()(${x})`;
    case "adaptive_avg_pool2d": return `layers.GlobalAveragePooling2D()(${x})`;
    case "relu": return `layers.ReLU()(${x})`;
    case "leaky_relu": return `layers.LeakyReLU(negative_slope=${number(c.negative_slope, 0.01)})(${x})`;
    case "gelu": return `layers.Activation("gelu")(${x})`;
    case "silu": return `layers.Activation("swish")(${x})`;
    case "softmax": return `layers.Softmax(axis=${number(c.dim, -1)})(${x})`;
    case "sigmoid": return `layers.Activation("sigmoid")(${x})`;
    case "tanh_act": return `layers.Activation("tanh")(${x})`;
    case "mish": return `layers.Activation("mish")(${x})`;
    case "add": return `layers.Add()([${inputs.join(", ")}])`;
    case "concatenate": return `layers.Concatenate(axis=${number(c.axis, -1)})([${inputs.join(", ")}])`;
    case "multiply": return `layers.Multiply()([${inputs.join(", ")}])`;
    case "average": return `layers.Average()([${inputs.join(", ")}])`;
    case "subtract": return `layers.Subtract()([${x}, ${y}])`;
    case "split": return `tf.split(${x}, num_or_size_splits=${number(c.num_splits, 2)}, axis=${number(c.dim, 1)})[0]`;
    case "lambda": return `layers.Lambda(lambda x: ${String(c.expression ?? "x")})(${x})`;
    default: return `layers.Lambda(lambda x: x, name=${pyString(`unsupported_${node.type}`)})(${x})`;
  }
}


/** A layer as written in the script; a frozen one is told not to train, and with `name` it carries the name the browser's layer has, so weights find it. */
function kerasLayer(node: BuilderNodeData, inputs: string[], name?: string): string {
  // A fused LeakyReLU is a layer of its own, with the slope the browser uses (Keras's own default is another).
  const leaky = ["dense", "conv1d", "conv2d", "conv3d"].includes(node.type) && node.config.activation === "leaky_relu";
  const layer = kerasLayerCore(leaky ? { ...node, config: { ...node.config, activation: "none" } } : node, inputs);
  const after = (written: string) => (leaky ? `layers.LeakyReLU(negative_slope=0.01)(${written})` : written);
  const options = [...(isFrozen(node) ? ["trainable=False"] : []), ...(name ? [`name=${pyString(name)}`] : [])];
  if (options.length === 0) return after(layer);
  const tail = `)(${inputs[0] ?? "model_input"})`;
  if (!layer.endsWith(tail)) return after(layer);
  const head = layer.slice(0, -tail.length);
  return after(`${head}${head.endsWith("(") ? "" : ", "}${options.join(", ")}${tail}`);
}

function dependencyBootstrap(packages: string[]): string[] {
  const imports = packages.map((item) => item.split(/[<>=]/)[0]);
  return [
    "# Dependencies are also written to requirements-remote.txt.",
    "# Missing packages are installed into the attached kernel once, then normal imports continue.",
    "import importlib.util as _dlway_importlib",
    "import subprocess as _dlway_subprocess",
    "import sys as _dlway_sys",
    `REQUIREMENTS = ${JSON.stringify(packages)}`,
    `IMPORT_NAMES = ${JSON.stringify(imports.map((name) => ({ "scikit-learn": "sklearn", tensorflow: "tensorflow", joblib: "joblib", numpy: "numpy", pandas: "pandas" })[name] ?? name.replaceAll("-", "_")))}`,
    "_missing = [pkg for pkg, module in zip(REQUIREMENTS, IMPORT_NAMES) if _dlway_importlib.find_spec(module) is None]",
    "if _missing:",
    "    print('Installing missing remote-kernel dependencies: ' + ', '.join(_missing))",
    "    _dlway_subprocess.check_call([_dlway_sys.executable, '-m', 'pip', 'install', *_missing])",
    "",
  ];
}

/** An exported script (lib/export/keras.ts) reads a file beside itself and installs nothing; the kernel target reads the rows DLWAY hands it. */
export interface PythonTargetOptions {
  standalone?: boolean;
  /** The file a standalone script reads when it is given no path: `data.csv` unless the export carries the data another way (a table the page does not hold is written as `data.parquet`). */
  dataFile?: string;
}

function datasetPrelude(dataset: SharedDataset | null | undefined, standalone = false, dataFile = "data.csv"): string[] {
  const head = [
    "import json",
    "import os",
    ...(standalone ? ["import sys"] : []),
    "import numpy as np",
    "import pandas as pd",
    "",
    `DATASET_NAME = ${pyString(dataset?.name ?? "No dataset")}`,
  ];
  if (standalone) {
    return [
      ...head,
      `_dataset_path = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get('DLWAY_DATASET_PATH', '')).strip() or os.path.join(os.path.dirname(os.path.abspath(__file__)), ${pyString(dataFile)})`,
      "_dataset_suffix = os.path.splitext(_dataset_path)[1].lower()",
      "if _dataset_suffix == '.csv': df = pd.read_csv(_dataset_path)",
      "elif _dataset_suffix in ('.jsonl', '.ndjson'): df = pd.read_json(_dataset_path, lines=True)",
      "elif _dataset_suffix == '.json': df = pd.read_json(_dataset_path)",
      "elif _dataset_suffix in ('.parquet', '.pq'): df = pd.read_parquet(_dataset_path)",
      "else: raise ValueError('Unsupported data format: ' + _dataset_suffix)",
      "if df.empty:",
      "    raise ValueError('The data file has no rows.')",
      "print(f'Dataset: {DATASET_NAME}: {len(df):,} rows × {len(df.columns)} columns')",
      "",
    ];
  }
  return [
    ...head,
    "if 'hubData' in globals():",
    "    df = pd.DataFrame(hubData)",
    "else:",
    "    _dataset_path = os.environ.get('DLWAY_DATASET_PATH', '').strip()",
    "    if not _dataset_path:",
    "        raise ValueError('No dataset was supplied. Run this file inside DLWAY or set DLWAY_DATASET_PATH to a CSV, JSON, JSONL, or Parquet file.')",
    "    _dataset_suffix = os.path.splitext(_dataset_path)[1].lower()",
    "    if _dataset_suffix == '.csv': df = pd.read_csv(_dataset_path)",
    "    elif _dataset_suffix in ('.jsonl', '.ndjson'): df = pd.read_json(_dataset_path, lines=True)",
    "    elif _dataset_suffix == '.json': df = pd.read_json(_dataset_path)",
    "    elif _dataset_suffix in ('.parquet', '.pq'): df = pd.read_parquet(_dataset_path)",
    "    else: raise ValueError('Unsupported DLWAY_DATASET_PATH format: ' + _dataset_suffix)",
    "if df.empty:",
    "    raise ValueError('The generated training script needs a non-empty dataset selected in Model Builder.')",
    "print(f'Dataset: {DATASET_NAME}: {len(df):,} rows × {len(df.columns)} columns')",
    "",
  ];
}

function classicalCode(nodes: BuilderNodeData[], dataset: SharedDataset | null | undefined, options?: GenerateTFJSCodeOptions, how: PythonTargetOptions = {}): GeneratedPythonModel {
  const node = nodes.find((item) => CLASSICAL_ALGORITHM_TYPES.has(item.type));
  const output = nodes.find((item) => item.type === "output" && String(item.config.targetColumn ?? "").trim());
  const schemaTarget = dataset?.mlSchema?.roles.find((role) => role.role === "target")?.name;
  const target = String(output?.config.targetColumn ?? schemaTarget ?? dataset?.headers.at(-1) ?? "target");
  const features = dataset ? resolveFeatureHeaders(dataset, collectOutputHeads(nodes)) : [];
  const c = node?.config ?? {};
  const needsNonNegativeFeatures = node?.type === "naive_bayes" && c.variant === "multinomial";
  const requirements = BASE_REQUIREMENTS.join("\n") + "\n";
  const lines = [
    how.standalone ? `# Generated by DLWAY Model Builder: a scikit-learn script. python this_file.py [${how.dataFile ?? "data.csv"}]` : "# Generated by DLWAY Model Builder. Remote Python / scikit-learn target",
    "# This is native Python generated from the graph, not converted JavaScript.",
    ...(how.standalone ? [] : dependencyBootstrap(BASE_REQUIREMENTS)),
    ...datasetPrelude(dataset, how.standalone, how.dataFile),
    "from joblib import dump",
    "from sklearn.compose import ColumnTransformer",
    "from sklearn.impute import SimpleImputer",
    "from sklearn.metrics import accuracy_score, mean_squared_error, silhouette_score",
    "from sklearn.model_selection import train_test_split",
    "from sklearn.pipeline import Pipeline",
    "from sklearn.preprocessing import MinMaxScaler, OneHotEncoder, StandardScaler",
    "",
    `TARGET = ${pyString(target)}`,
    `FEATURES = ${JSON.stringify(features)}`,
    "if TARGET not in df.columns:",
    "    raise ValueError(f'Target column {TARGET!r} is not present in the selected dataset.')",
    "if not FEATURES:",
    "    FEATURES = [name for name in df.columns if name not in {TARGET, 'split'}]",
    "X = df[FEATURES].copy()",
    "y = df[TARGET].copy()",
    "numeric = X.select_dtypes(include=['number', 'bool']).columns.tolist()",
    "categorical = [name for name in FEATURES if name not in numeric]",
    "preprocess = ColumnTransformer([",
    `    ('num', Pipeline([('impute', SimpleImputer(strategy='median')), ('scale', ${needsNonNegativeFeatures ? "MinMaxScaler()" : "StandardScaler()"})]), numeric),`,
    "    ('cat', Pipeline([('impute', SimpleImputer(strategy='most_frequent')), ('onehot', OneHotEncoder(handle_unknown='ignore', sparse_output=False))]), categorical),",
    "]) ",
    "",
  ];

  let estimator = "LinearRegression()";
  let estimatorImport = "from sklearn.linear_model import LinearRegression";
  let unsupervised = false;
  const regression = node?.type === "linear_regression" || ((node?.type === "random_forest" || node?.type === "gradient_boosting") && c.taskType === "regression");
  switch (node?.type) {
    case "logistic_regression":
      estimatorImport = "from sklearn.linear_model import LogisticRegression";
      estimator = `LogisticRegression(max_iter=${number(c.iterations, 1000)}, C=${1 / Math.max(number(c.regStrength, 0.01), 1e-9)}, solver="saga", penalty=${c.regularization === "none" ? "None" : pyString(c.regularization ?? "l2")}${c.regularization === "elasticnet" ? `, l1_ratio=${number(c.l1Ratio, 0.5)}` : ""})`;
      break;
    case "decision_tree":
      estimatorImport = "from sklearn.tree import DecisionTreeClassifier";
      estimator = `DecisionTreeClassifier(max_depth=${number(c.maxDepth, 6)}, min_samples_split=${number(c.minSamplesSplit, 2)}, criterion=${pyString(c.criterion ?? "entropy")}, random_state=42)`;
      break;
    case "random_forest":
      estimatorImport = regression ? "from sklearn.ensemble import RandomForestRegressor" : "from sklearn.ensemble import RandomForestClassifier";
      estimator = `${regression ? "RandomForestRegressor" : "RandomForestClassifier"}(n_estimators=${number(c.numTrees, 50)}, max_depth=${number(c.maxDepth, 8)}, min_samples_split=${number(c.minSamplesSplit, 2)}, max_features=${c.maxFeatures === "all" ? "None" : pyString(c.maxFeatures ?? "sqrt")}, random_state=42, n_jobs=-1)`;
      break;
    case "gradient_boosting":
      estimatorImport = regression ? "from sklearn.ensemble import GradientBoostingRegressor" : "from sklearn.ensemble import GradientBoostingClassifier";
      estimator = `${regression ? "GradientBoostingRegressor" : "GradientBoostingClassifier"}(n_estimators=${number(c.numTrees, 100)}, learning_rate=${number(c.learningRate, 0.1)}, max_depth=${number(c.maxDepth, 3)}, min_samples_leaf=${number(c.minSamplesLeaf, 5)}, subsample=${number(c.subsample, 1)}, random_state=42)`;
      break;
    case "adaboost":
      estimatorImport = "from sklearn.ensemble import AdaBoostClassifier";
      estimator = `AdaBoostClassifier(n_estimators=${number(c.numEstimators, 50)}, random_state=42)`;
      break;
    case "knn":
      estimatorImport = "from sklearn.neighbors import KNeighborsClassifier";
      estimator = `KNeighborsClassifier(n_neighbors=${number(c.k, 5)}, metric=${pyString(c.metric ?? "euclidean")}, p=${number(c.p, 2)}, weights=${pyString(c.weighting ?? "uniform")})`;
      break;
    case "kmeans":
      estimatorImport = "from sklearn.cluster import KMeans";
      estimator = `KMeans(n_clusters=${number(c.k, 3)}, init=${pyString(c.initMethod === "random" ? "random" : "k-means++")}, n_init=${number(c.numInit, 10)}, max_iter=${number(c.maxIterations, 100)}, random_state=42)`;
      unsupervised = true;
      break;
    case "naive_bayes":
      estimatorImport = c.variant === "multinomial" ? "from sklearn.naive_bayes import MultinomialNB" : c.variant === "bernoulli" ? "from sklearn.naive_bayes import BernoulliNB" : "from sklearn.naive_bayes import GaussianNB";
      estimator = c.variant === "multinomial" ? `MultinomialNB(alpha=${number(c.alpha, 1)})` : c.variant === "bernoulli" ? `BernoulliNB(alpha=${number(c.alpha, 1)})` : "GaussianNB()";
      break;
    case "svm":
      estimatorImport = "from sklearn.svm import SVC";
      estimator = `SVC(kernel=${pyString(c.kernel ?? "linear")}, gamma=${c.gamma && Number(c.gamma) > 0 ? number(c.gamma, 1) : pyString("scale")}, degree=${number(c.degree, 3)}, probability=True, random_state=42)`;
      break;
    case "density_estimation":
      estimatorImport = c.method === "parzen" ? "from sklearn.neighbors import KernelDensity" : "from sklearn.mixture import GaussianMixture";
      estimator = c.method === "parzen"
        ? `KernelDensity(kernel="gaussian", bandwidth=${number(c.bandwidth, 1)})`
        : "GaussianMixture(n_components=1, covariance_type=\"diag\", random_state=42)";
      unsupervised = true;
      break;
  }
  lines.push(estimatorImport, `estimator = ${estimator}`, "model = Pipeline([('preprocess', preprocess), ('estimator', estimator)])", "");
  if (unsupervised) {
    lines.push(
      "model.fit(X)",
      "labels = model.named_steps['estimator'].labels_ if hasattr(model.named_steps['estimator'], 'labels_') else None",
      "if labels is not None and len(set(labels)) > 1:",
      "    transformed = model.named_steps['preprocess'].transform(X)",
      "    print(f'Silhouette score: {silhouette_score(transformed, labels):.4f}')",
    );
    if (node?.type === "density_estimation") {
      lines.push(
        "density_scores = model.score_samples(X)",
        `density_threshold = np.percentile(density_scores, ${number(c.epsilonPercentile, 5)})`,
        "anomaly_flags = density_scores < density_threshold",
        "print(f'Anomalies below density threshold: {int(anomaly_flags.sum())} / {len(anomaly_flags)}')",
      );
    }
  } else {
    lines.push(
      "if 'split' in df.columns and (df['split'].astype(str) == 'train').any():",
      "    train_mask = df['split'].astype(str) == 'train'",
      "    X_train, X_test = X[train_mask], X[~train_mask]",
      "    y_train, y_test = y[train_mask], y[~train_mask]",
      "else:",
      "    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)",
      "model.fit(X_train, y_train)",
      "pred = model.predict(X_test)",
      regression ? "print(f'RMSE: {mean_squared_error(y_test, pred) ** 0.5:.4f}')" : "print(f'Accuracy: {accuracy_score(y_test, pred):.4f}')",
    );
  }
  lines.push(
    `MODEL_PATH = ${pyString(`${options?.modelName?.trim() || "my-model"}.joblib`)}`,
    "dump(model, MODEL_PATH)",
    "print(f'Saved model to {MODEL_PATH}')",
  );
  return { code: lines.join("\n"), filename: "generated_model.py", requirements, requirementsFilename: "requirements-remote.txt" };
}

function neuralCode(nodes: BuilderNodeData[], connections: Connection[], dataset: SharedDataset | null | undefined, options?: GenerateTFJSCodeOptions, how: PythonTargetOptions = {}): GeneratedPythonModel {
  const packages = [...BASE_REQUIREMENTS, "tensorflow>=2.16"];
  const requirements = packages.join("\n") + "\n";
  const sorted = topoSort(nodes, connections);
  const inputNodes = sorted.filter((node) => node.type === "input");
  const skip = new Set(["output", "cross_entropy", "mse_loss", "bce_loss", "adam", "adamw", "sgd", "rmsprop", "comment", "group_box"]);
  const moduleNodes = sorted.filter((node) => node.type !== "input" && !skip.has(node.type));
  const outputHeads = collectOutputHeads(sorted);
  const featureHeaders = resolveFeatureHeaders(dataset, outputHeads);
  const fallbackInputShape = [Math.max(featureHeaders.length, 1)];
  const inputShapes = inputNodes.length > 0
    ? inputNodes.map((node) => shapeValues(node.config.shape, fallbackInputShape))
    : [fallbackInputShape];
  const shape = inputNodes[0]
    ? tuple(inputNodes[0].config.shape, fallbackInputShape)
    : tuple(undefined, fallbackInputShape);
  const variables = new Map<string, string>();
  const lines = [
    how.standalone ? `# Generated by DLWAY Model Builder: a TensorFlow/Keras script. python this_file.py [${how.dataFile ?? "data.csv"}]` : "# Generated by DLWAY Model Builder. Remote Python / TensorFlow target",
    "# This is native Python generated from the graph, not converted JavaScript.",
    ...(how.standalone ? [] : dependencyBootstrap(packages)),
    ...datasetPrelude(dataset, how.standalone, how.dataFile),
    "import tensorflow as tf",
    "from tensorflow import keras",
    "from tensorflow.keras import layers",
    "from sklearn.model_selection import train_test_split",
    "",
    "@keras.utils.register_keras_serializable(package='DLWAY')",
    "class RMSNorm(layers.Layer):",
    "    def __init__(self, epsilon=1e-6, **kwargs):",
    "        super().__init__(**kwargs)",
    "        self.epsilon = epsilon",
    "    def build(self, input_shape):",
    "        self.scale = self.add_weight(name='scale', shape=(input_shape[-1],), initializer='ones')",
    "    def call(self, inputs):",
    "        rms = tf.sqrt(tf.reduce_mean(tf.square(inputs), axis=-1, keepdims=True) + self.epsilon)",
    "        return inputs / rms * self.scale",
    "",
    "@keras.utils.register_keras_serializable(package='DLWAY')",
    "class SinusoidalPositionEncoding(layers.Layer):",
    "    def __init__(self, max_len, d_model, **kwargs):",
    "        super().__init__(**kwargs)",
    "        self.max_len, self.d_model = max_len, d_model",
    "    def call(self, inputs):",
    "        length = tf.shape(inputs)[1]",
    "        position = tf.cast(tf.range(length)[:, None], tf.float32)",
    "        dims = tf.cast(tf.range(self.d_model)[None, :], tf.float32)",
    "        angles = position / tf.pow(10000.0, (2.0 * tf.floor(dims / 2.0)) / float(self.d_model))",
    "        encoding = tf.where(tf.cast(tf.range(self.d_model) % 2, tf.bool)[None, :], tf.cos(angles), tf.sin(angles))",
    "        return inputs + encoding[None, :, :]",
    "",
    "class TransformerEncoderBlock(layers.Layer):",
    "    def __init__(self, d_model, heads, ff_dim, dropout, **kwargs):",
    "        super().__init__(**kwargs)",
    "        self.attn = layers.MultiHeadAttention(num_heads=heads, key_dim=max(1, d_model // heads), dropout=dropout)",
    "        self.ffn = keras.Sequential([layers.Dense(ff_dim, activation='gelu'), layers.Dropout(dropout), layers.Dense(d_model)])",
    "        self.norm1, self.norm2 = layers.LayerNormalization(), layers.LayerNormalization()",
    "    def call(self, x):",
    "        x = self.norm1(x + self.attn(x, x))",
    "        return self.norm2(x + self.ffn(x))",
    "",
    "class TransformerDecoderBlock(layers.Layer):",
    "    def __init__(self, d_model, heads, ff_dim, dropout, **kwargs):",
    "        super().__init__(**kwargs)",
    "        self.self_attn = layers.MultiHeadAttention(num_heads=heads, key_dim=max(1, d_model // heads), dropout=dropout)",
    "        self.cross_attn = layers.MultiHeadAttention(num_heads=heads, key_dim=max(1, d_model // heads), dropout=dropout)",
    "        self.ffn = keras.Sequential([layers.Dense(ff_dim, activation='gelu'), layers.Dropout(dropout), layers.Dense(d_model)])",
    "        self.norm1, self.norm2, self.norm3 = layers.LayerNormalization(), layers.LayerNormalization(), layers.LayerNormalization()",
    "    def call(self, x, context):",
    "        x = self.norm1(x + self.self_attn(x, x))",
    "        x = self.norm2(x + self.cross_attn(x, context))",
    "        return self.norm3(x + self.ffn(x))",
    "",
  ];

  if (inputNodes.length === 0) {
    lines.push(`model_input = keras.Input(shape=${shape}, name="input")`);
  } else {
    inputNodes.forEach((node, index) => {
      const name = `input_${index}`;
      variables.set(node.id, name);
      lines.push(`${name} = keras.Input(shape=${tuple(node.config.shape, fallbackInputShape)}, name=${pyString(identifier(node.id, name))})`);
    });
  }
  for (const [index, node] of moduleNodes.entries()) {
    const vars = incoming(connections, node.id).map((connection) => variables.get(connection.fromNode)).filter((value): value is string => Boolean(value));
    if (vars.length === 0) vars.push(inputNodes.length > 0 ? variables.get(inputNodes[0].id)! : "model_input");
    const variable = `x_${index}_${identifier(node.type, "layer")}`;
    lines.push(`${variable} = ${kerasLayer(node, vars, how.standalone && WEIGHTED_LAYER_TYPES.has(node.type) ? layerName(node) : undefined)}`);
    variables.set(node.id, variable);
  }
  const fallbackOutput = moduleNodes.length > 0 ? variables.get(moduleNodes.at(-1)!.id)! : inputNodes.length > 0 ? variables.get(inputNodes[0].id)! : "model_input";
  const outputVars: string[] = [];
  const losses: string[] = [];
  if (outputHeads.length > 0) {
    outputHeads.forEach((head, index) => {
      const outputNode = sorted.filter((node) => node.type === "output" && String(node.config.targetColumn ?? "").trim())[index];
      const parentId = outputNode ? incoming(connections, outputNode.id)[0]?.fromNode : undefined;
      const parent = (parentId && variables.get(parentId)) || fallbackOutput;
      // One output: the layers drawn are the whole model, as in the browser, which adds no layer of its own. With several, each head is a Dense of its own (as the browser does).
      if (outputHeads.length === 1 && moduleNodes.length > 0) {
        outputVars.push(parent);
        losses.push(head.lossFn);
        return;
      }
      const labels = dataset ? computeLabelValues(dataset, head.targetColumn) : [];
      const units = head.taskType === "regression" || head.taskType === "binary" ? 1 : Math.max(labels.length, 2);
      const headActivation = head.taskType === "regression" ? "linear" : head.taskType === "binary" ? "sigmoid" : "softmax";
      const variable = `output_${identifier(head.name, String(index))}`;
      lines.push(`${variable} = layers.Dense(${units}, activation=${pyString(headActivation)}, name=${pyString(head.name)})(${parent})`);
      outputVars.push(variable);
      losses.push(head.lossFn);
    });
  } else {
    outputVars.push(fallbackOutput);
    const lossNode = sorted.find((node) => ["cross_entropy", "mse_loss", "bce_loss"].includes(node.type));
    losses.push(lossNode?.type === "mse_loss" ? "mse" : lossNode?.type === "bce_loss" ? "binary_crossentropy" : "sparse_categorical_crossentropy");
  }
  const modelInputs = inputNodes.length > 0 ? inputNodes.map((node) => variables.get(node.id)!).join(", ") : "model_input";
  lines.push(`model = keras.Model(inputs=[${modelInputs}], outputs=[${outputVars.join(", ")}], name=${pyString(identifier(options?.modelName?.trim() || "dlway_model", "dlway_model"))})`);
  const optimizerNode = sorted.find((node) => ["adam", "adamw", "sgd", "rmsprop"].includes(node.type));
  const lr = number(optimizerNode?.config.lr, 0.001);
  const optimizer = optimizerNode?.type === "sgd"
    ? `keras.optimizers.SGD(learning_rate=${lr}, momentum=${number(optimizerNode.config.momentum, 0.9)})`
    : optimizerNode?.type === "rmsprop"
      ? `keras.optimizers.RMSprop(learning_rate=${lr}, momentum=${number(optimizerNode.config.momentum, 0)})`
      : optimizerNode?.type === "adamw"
        ? `keras.optimizers.AdamW(learning_rate=${lr}, weight_decay=${number(optimizerNode.config.weight_decay, 0.01)})`
        : `keras.optimizers.Adam(learning_rate=${lr})`;
  const metricsExpression = outputHeads.length > 1
    ? `{${outputHeads.map((head) => `${pyString(head.name)}: [${pyString(head.taskType === "regression" ? "mae" : "accuracy")}]`).join(", ")}}`
    : `[${pyString(outputHeads[0]?.taskType === "regression" ? "mae" : "accuracy")}]`;
  lines.push(
    `model.compile(optimizer=${optimizer}, loss=${outputVars.length > 1 ? JSON.stringify(losses) : pyString(losses[0])}, metrics=${metricsExpression})`,
    "model.summary()",
    "",
  );
  lines.push(
    `FEATURE_COLUMNS = ${JSON.stringify(featureHeaders)}`,
    "if 'media_ref' in df.columns:",
    "    raise ValueError('Remote Model Builder does not decode browser image manifests yet. Materialize flattened numeric pixels/features first, or use Browser · TF.js for image-manifest training.')",
    "if not FEATURE_COLUMNS:",
    "    raise ValueError('No usable feature columns were found. Configure an Output target or Schema roles first.')",
    "_feature_frame = df[FEATURE_COLUMNS].copy()",
    "for _feature_name in FEATURE_COLUMNS:",
    "    if pd.api.types.is_numeric_dtype(_feature_frame[_feature_name]) or pd.api.types.is_bool_dtype(_feature_frame[_feature_name]):",
    "        _numeric_feature = pd.to_numeric(_feature_frame[_feature_name], errors='coerce')",
    "        _feature_frame[_feature_name] = _numeric_feature.fillna(_numeric_feature.median() if _numeric_feature.notna().any() else 0)",
    "    else:",
    "        _feature_frame[_feature_name] = pd.factorize(_feature_frame[_feature_name].fillna('').astype(str), sort=True)[0]",
    "X_TABLE = _feature_frame.astype('float32').to_numpy()",
    `INPUT_SHAPES = ${JSON.stringify(inputShapes)}`,
    "_input_widths = [int(np.prod(shape)) for shape in INPUT_SHAPES]",
    "if X_TABLE.shape[1] != sum(_input_widths):",
    "    raise ValueError('The model inputs need ' + str(sum(_input_widths)) + ' flattened feature values per row (' + str(INPUT_SHAPES) + '), but the selected dataset provides ' + str(X_TABLE.shape[1]) + '. Use PrepFlow to create flattened numeric features or adjust the Input shape(s). Browser-only image paths cannot be read by a remote kernel.')",
    "_model_inputs, _input_offset = [], 0",
    "for _input_shape, _input_width in zip(INPUT_SHAPES, _input_widths):",
    "    _input_values = X_TABLE[:, _input_offset:_input_offset + _input_width]",
    "    _model_inputs.append(_input_values.reshape((len(X_TABLE), *_input_shape)))",
    "    _input_offset += _input_width",
    "X = _model_inputs[0] if len(_model_inputs) == 1 else _model_inputs",
  );
  const headsForTraining = outputHeads.length > 0 ? outputHeads : [{ name: "output", targetColumn: dataset?.headers.at(-1) ?? "target", taskType: "classification" as const, lossFn: losses[0], lossWeight: 1 }];
  headsForTraining.forEach((head) => {
    if (head.taskType === "regression") lines.push(`y_${identifier(head.name, "output")} = pd.to_numeric(df[${pyString(head.targetColumn)}], errors="coerce").fillna(0).astype("float32").to_numpy()`);
    else {
      const name = identifier(head.name, "output");
      lines.push(`y_${name}, labels_${name} = pd.factorize(df[${pyString(head.targetColumn)}].astype(str), sort=True)`);
      if (head.taskType === "classification" && head.lossFn === "categorical_crossentropy") {
        lines.push(`y_${name} = keras.utils.to_categorical(y_${name}, num_classes=len(labels_${name}))`);
      }
    }
  });
  const yExpression = headsForTraining.length > 1
    ? `{${headsForTraining.map((head) => `${pyString(head.name)}: y_${identifier(head.name, "output")}`).join(", ")}}`
    : `y_${identifier(headsForTraining[0].name, "output")}`;
  lines.push(
    `Y = ${yExpression}`,
    "if 'split' in df.columns and (df['split'].astype(str) == 'train').any():",
    "    train_idx = np.flatnonzero(df['split'].astype(str).to_numpy() == 'train')",
    "    val_idx = np.flatnonzero(df['split'].astype(str).to_numpy() != 'train')",
    "else:",
    "    train_idx, val_idx = train_test_split(np.arange(len(df)), test_size=0.2, random_state=42)",
    "def take(values, indices):",
    "    if isinstance(values, dict): return {key: value[indices] for key, value in values.items()}",
    "    if isinstance(values, list): return [value[indices] for value in values]",
    "    return values[indices]",
    "callbacks = []",
  );
  const checkpointPath = `${options?.modelName?.trim() || "my-model"}.checkpoint.weights.h5`;
  if (options?.resume) {
    lines.push(
      "import os",
      `if os.path.exists(${pyString(checkpointPath)}):`,
      `    model.load_weights(${pyString(checkpointPath)})`,
      `    print(${pyString(`Resumed weights from ${checkpointPath}`)})`,
    );
  }
  if (options?.checkpointFrequency && options.checkpointFrequency > 0) {
    lines.push(
      "callbacks.append(keras.callbacks.LambdaCallback(",
      `    on_epoch_end=lambda epoch, logs: model.save_weights(${pyString(checkpointPath)}) if (epoch + 1) % ${Math.max(1, Math.floor(options.checkpointFrequency))} == 0 else None`,
      "))",
    );
  }
  if (options?.earlyStopping?.enabled) {
    lines.push(`callbacks.append(keras.callbacks.EarlyStopping(monitor="val_loss", patience=${Math.max(1, options.earlyStopping.patience ?? 3)}, restore_best_weights=True))`);
  }
  const epochs = Math.max(1, Math.floor(options?.epochs ?? 10));
  if (how.standalone) {
    lines.push(
      "# Weights trained in DLWAY, when weights.npz is beside this file: each layer takes the ones of its name. DLWAY_EPOCHS=0 then scores them without training.",
      "_weights_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'weights.npz')",
      "if os.path.exists(_weights_path):",
      "    _weights = np.load(_weights_path)",
      "    for _layer in model.layers:",
      "        _keys = sorted((k for k in _weights.files if k.rsplit('#', 1)[0] == _layer.name), key=lambda k: int(k.rsplit('#', 1)[1]))",
      "        if _keys: _layer.set_weights([_weights[k] for k in _keys])",
      "    print(f'Loaded the trained weights from {_weights_path}')",
      `EPOCHS = int(os.environ.get('DLWAY_EPOCHS', '${epochs}'))`,
    );
  }
  lines.push(
    "history = model.fit(",
    "    take(X, train_idx), take(Y, train_idx),",
    `    epochs=${how.standalone ? "EPOCHS" : epochs}, batch_size=${Math.max(1, Math.floor(options?.batchSize ?? 32))}, shuffle=${options?.shuffle === false ? "False" : "True"},`,
    "    validation_data=(take(X, val_idx), take(Y, val_idx)) if len(val_idx) else None,",
    "    callbacks=callbacks, verbose=2,",
    ")",
    `MODEL_PATH = ${pyString(`${options?.modelName?.trim() || "my-model"}.keras`)}`,
    "model.save(MODEL_PATH)",
    "print(f'Saved model to {MODEL_PATH}')",
  );
  return { code: lines.join("\n"), filename: "generated_model.py", requirements, requirementsFilename: "requirements-remote.txt" };
}

export function generatePythonModelCode(
  nodes: BuilderNodeData[],
  connections: Connection[],
  dataset?: SharedDataset | null,
  options?: GenerateTFJSCodeOptions,
  how?: PythonTargetOptions,
): GeneratedPythonModel {
  return isClassicalGraph(nodes)
    ? classicalCode(nodes, dataset, options, how)
    : neuralCode(nodes, connections, dataset, options, how);
}
