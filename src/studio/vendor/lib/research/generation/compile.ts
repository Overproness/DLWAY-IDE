import type { EffectiveConfig, Experiment, GenerationTarget, ResearchSpec, GenerationManifest } from "../types";
import { specSchema, completeArchitecture } from "../schemas";
import { configuredArchitecture, resolveConfig, validateConfig } from "../config/resolve";
import { REGISTRY } from "../datasets/registry";
import { parameterDefinitions } from "../config/definitions";
import { inferShapes, type CompiledArchitecture } from "./shapeInference";
import { fingerprint, newId, sha256 } from "../hash";
import { RESEARCH_VERSIONS } from "../limits";
import { NATIVE_RUNTIME, NATIVE_PLOTS } from "./templates/native";
import { OOM_GUARD_PY } from "@/lib/training/oom/guardPy";
import { TFJS_RUNTIME, TFJS_CLI } from "./templates/browser";
import { CLASSICAL_RUNTIME } from './templates/classical';
import { SVG_PLOTS } from './templates/svg';
import { figureMeasurements } from '../figures/measurements';
import { researchGraph } from './graph';
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

export function safeProjectPath(path: string): boolean {
  return path.length > 0 && path.length < 256 && !path.includes("\\") && !path.startsWith("/") && !path.includes(":") && !/[\u0000-\u001f]/.test(path) && path.split("/").every(part => part !== "" && part !== "." && part !== ".." && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) && !/[ .]$/.test(part)) && !/(^|\/)(\.env(?:\..*)?|\.aws|\.ssh|\.git|credentials(?:\..*)?)($|\/)/i.test(path);
}
export function validateFilePaths(files: Record<string, string>): void {
  const paths = new Set<string>(); for (const path of Object.keys(files)) { if (!safeProjectPath(path) || paths.has(path.toLowerCase())) throw new Error(`Unsafe or colliding generated path: ${path}`); paths.add(path.toLowerCase()); }
}
export function portableConfigSchema(experiment: Experiment, target: GenerationTarget): Record<string, unknown> {
  const definitions = parameterDefinitions(experiment, target);
  const properties = Object.fromEntries(definitions.map(def => [def.id, { type: def.type === "enum" ? "string" : def.type === "list" ? "array" : def.type === "integer" ? "integer" : def.type, ...(def.type === "list" ? { items: { type: "string" } } : {}), ...(def.options ? { enum: def.options } : {}), ...(def.min !== undefined ? { minimum: def.min } : {}), ...(def.max !== undefined ? { maximum: def.max } : {}), ...(def.exclusiveMax !== undefined ? { exclusiveMaximum: def.exclusiveMax } : {}) }]));
  const rules = definitions.filter(def => def.when).map(def => ({ if: { properties: { [def.when!.path]: { enum: def.when!.values } }, required: [def.when!.path] }, then: { required: [def.id] } }));
  return { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties, required: definitions.filter(def => !def.when).map(def => def.id), additionalProperties: false, ...(rules.length ? { allOf: rules } : {}) };
}
/** ResNet's "option A" shortcut: every stride-th pixel, then zero channels after the ones there are. */
const PAD_CHANNELS = `class PadChannels(nn.Module):\n    def __init__(self, channels, stride):\n        super().__init__()\n        self.channels, self.stride = int(channels), int(stride)\n\n    def forward(self, x):\n        x = x[:, :, ::self.stride, ::self.stride]\n        return nn.functional.pad(x, (0, 0, 0, 0, 0, self.channels - x.shape[1]))\n\n\n`;
function nativeModel(compiled: CompiledArchitecture): string {
  const modules: string[] = [], forward = ["        values = {'input': x}"];
  const expressions = new Map<string, string[]>([['input', compiled.inputShape.map(String)]]);
  const channels = (shape: string[]) => shape.length === 1 ? shape[0] : compiled.layout === "NCHW" ? shape[0] : shape[2];
  const param = (id: string, key: string) => `c[${JSON.stringify(`model.${id}.${key}`)}]`;
  for (const { operation: op, inputShapes } of compiled.operations) {
    const p = (key: string) => param(op.id, key), shape = inputShapes[0], inputExpression = expressions.get(op.inputs[0])!;
    let outputExpression = [...inputExpression], layerCode = "";
    switch (op.kind) {
      case "dense": layerCode = `nn.Linear(${inputExpression[0]}, ${p("units")}, bias=${p("bias")})`; outputExpression = [p('units')]; break;
      case "conv2d": layerCode = `nn.Conv2d(${channels(inputExpression)}, ${p("filters")}, ${p("kernelSize")}, stride=${p("stride")}, padding=(0 if ${p("padding")} == 'valid' else ${p("padding")}), dilation=1, groups=1, bias=${p("bias")}, padding_mode='zeros')`; break;
      case "maxpool2d": case "avgpool2d":
        if (op.params.padding === "same") throw new Error(`${op.id}: native pooling same padding is not a verified mapping; specify numeric/valid padding.`);
        layerCode = `nn.${op.kind === "maxpool2d" ? "MaxPool2d" : "AvgPool2d"}(${p("kernelSize")}, stride=${p("stride")}, padding=(0 if ${p("padding")} == 'valid' else ${p("padding")}), ceil_mode=False${op.kind === "avgpool2d" ? ", count_include_pad=True" : ", dilation=1, return_indices=False"})`; break;
      case "pad_channels": {
        layerCode = `PadChannels(${p("channels")}, ${p("stride")})`;
        const h = compiled.layout === "NCHW" ? 1 : 0, channel = compiled.layout === "NCHW" ? 0 : 2;
        outputExpression[h] = `((${inputExpression[h]} + ${p("stride")} - 1) // ${p("stride")})`;
        outputExpression[h + 1] = `((${inputExpression[h + 1]} + ${p("stride")} - 1) // ${p("stride")})`;
        outputExpression[channel] = p("channels");
        break;
      }
      case "flatten": layerCode = "nn.Flatten(start_dim=1, end_dim=-1)"; outputExpression = ['(' + inputExpression.join(' * ') + ')']; break;
      case "relu": layerCode = "nn.ReLU(inplace=False)"; break;
      case "sigmoid": layerCode = "nn.Sigmoid()"; break;
      case "tanh": layerCode = "nn.Tanh()"; break;
      case "softmax": layerCode = "nn.Softmax(dim=-1)"; break;
      case "dropout": layerCode = `nn.Dropout(p=${p("rate")}, inplace=False)`; break;
      case "batchnorm": layerCode = `nn.${shape.length === 1 ? "BatchNorm1d" : "BatchNorm2d"}(${channels(inputExpression)}, eps=${p("epsilon")}, momentum=${p("momentum")}, affine=${p("affine")}, track_running_stats=True)`; break;
      case "globalavgpool2d": layerCode = "nn.Sequential(nn.AdaptiveAvgPool2d((1,1)), nn.Flatten(1))"; outputExpression = [channels(inputExpression)]; break;
    }
    if (['conv2d', 'maxpool2d', 'avgpool2d'].includes(op.kind)) {
      const h = compiled.layout === 'NCHW' ? 1 : 0, channel = compiled.layout === 'NCHW' ? 0 : 2;
      const dimension = (value: string) => `((${value} + ${p('stride')} - 1) // ${p('stride')} if ${p('padding')} == 'same' else (${value} + 2 * (0 if ${p('padding')} == 'valid' else ${p('padding')}) - ${p('kernelSize')}) // ${p('stride')} + 1)`;
      outputExpression[h] = dimension(inputExpression[h]); outputExpression[h + 1] = dimension(inputExpression[h + 1]);
      if (op.kind === 'conv2d') outputExpression[channel] = p('filters');
    }
    if (op.kind === 'concat') {
      const axis = Number(op.params.axis);
      outputExpression[axis] = '(' + op.inputs.map(input => expressions.get(input)![axis]).join(' + ') + ')';
    }
    expressions.set(op.id, outputExpression);
    if (layerCode) { modules.push(`        self.layers[${JSON.stringify(op.id)}] = ${layerCode}`); forward.push(`        values[${JSON.stringify(op.id)}] = self._call(${JSON.stringify(op.id)}, values[${JSON.stringify(op.inputs[0])}])`); }
    else if (op.kind === "add") forward.push(`        values[${JSON.stringify(op.id)}] = ${op.inputs.map(input => `values[${JSON.stringify(input)}]`).join(" + ")}`);
    else if (op.kind === "concat") forward.push(`        values[${JSON.stringify(op.id)}] = torch.cat([${op.inputs.map(input => `values[${JSON.stringify(input)}]`).join(", ")}], dim=${p("axis")} + 1)`);
  }
  const out = compiled.operations[compiled.operations.length - 1].operation.id;
  const helpers = compiled.operations.some(({ operation }) => operation.kind === "pad_channels") ? PAD_CHANNELS : "";
  return `import torch\nfrom torch import nn\nfrom torch.utils.checkpoint import checkpoint\n\n${helpers}class Model(nn.Module):\n    # Set by the out-of-memory guard (src/dlway_oom.py) when one example at a time still does not fit: each layer is recomputed in the backward pass instead of kept.\n    dlway_checkpointing = False\n\n    def __init__(self, c):\n        super().__init__()\n        self.layers = nn.ModuleDict()\n${modules.join("\n")}\n        for layer in self.layers.values():\n            if isinstance(layer, (nn.Linear, nn.Conv2d)):\n                nn.init.xavier_uniform_(layer.weight, gain=1.0)\n                if layer.bias is not None: nn.init.zeros_(layer.bias)\n\n    def _call(self, name, x):\n        layer = self.layers[name]\n        if self.dlway_checkpointing and self.training and torch.is_grad_enabled() and any(p.requires_grad for p in layer.parameters()):\n            return checkpoint(layer, x, use_reentrant=False, preserve_rng_state=True)\n        return layer(x)\n\n    def forward(self, x):\n${forward.join("\n")}\n        return values[${JSON.stringify(out)}]\n`;
}
export async function compileProject(specInput: ResearchSpec, experimentId: string, target: GenerationTarget, boundFiles: Record<string, string> = {}): Promise<GenerationManifest> {
  const spec = specSchema.parse(specInput), experiment = spec.experiments.find(exp => exp.id === experimentId);
  if (!experiment) throw new Error("Selected experiment is missing.");
  if (spec.conflicts.some(c => c.experimentId === experimentId && c.severity === "blocking" && !c.resolvedAt)) throw new Error("Resolve blocking source conflicts before generation.");
  if (!completeArchitecture(experiment.architecture)) throw new Error("This experiment's network was not read completely (it needs an input size, layers and an output), so no project can be generated for it.");
  if (experiment.task === "unsupported" || target === 'sklearn' && experiment.task !== 'classical_classification' || target !== 'sklearn' && experiment.task === 'classical_classification') throw new Error("Select the verified target for this experiment family.");
  const { config, provenance, definitions } = resolveConfig(experiment, target); const errors = validateConfig(experiment, target, config);
  const unmapped = Object.keys(experiment.parameters).filter(path => !definitions.some(def => def.id === path));
  if (unmapped.length) throw new Error('Reported parameters have no verified compiler mapping: ' + unmapped.join(', '));
  if (Object.values(experiment.parameters).some(value => ['conflict', 'blocking'].includes(value.status))) throw new Error('Resolve blocking reported parameters before generation.');
  if (Object.keys(errors).length) throw new Error(Object.entries(errors).map(([key, message]) => `${key}: ${message}`).join("\n"));
  const architecture = configuredArchitecture(experiment, config), compiled = inferShapes(architecture, target);
  if (target === "tfjs" && architecture.layout === "NCHW") throw new Error("Browser image template requires NHWC. Use native PyTorch for NCHW.");
  if (target === "pytorch" && architecture.layout === "NHWC") throw new Error("Native image template requires NCHW. Select the explicit channel-first architecture.");
  if (compiled.outputShape.length !== 1 || (experiment.task.includes("classification") && compiled.outputShape[0] < 2) || (experiment.task.includes("regression") && compiled.outputShape[0] !== 1)) throw new Error("Model output is incompatible with the task head.");
  if (target === "pytorch" && experiment.task.includes("classification") && architecture.output !== "logits") throw new Error("Native classifier needs logits with cross-entropy; do not silently change the paper head.");
  if (target === 'sklearn' && architecture.output !== 'probabilities') throw new Error('The logistic-regression template returns probabilities. Accept that explicit output contract.');
  const document = (values: EffectiveConfig, mode: "smoke" | "full") => ({ schemaVersion: 1, mode, task: experiment.task, experimentId, specHash: spec.hash, values, architecture, compiled, outputSize: compiled.outputShape[0] });
  const generationId = newId("generation");
  const files: Record<string, string> = {
    "configs/paper.json": json(Object.fromEntries(Object.entries(provenance).map(([key, value]) => [key, value.reportedCandidates.map(candidate => ({ value: candidate.value, evidence: candidate.evidence }))]))),
    "configs/effective.json": json(document(config, "full")), "configs/smoke.json": json(document(target === 'sklearn' ? config : { ...config, epochs: 2, batchSize: 8, device: "cpu" }, "smoke")),
    "configs/provenance.json": json(provenance), "configs/schema.json": json(portableConfigSchema(experiment, target)), "configs/parameters.json": json({ schemaVersion: 1, definitions, provenance }),
    "research/spec.json": json(spec), "research/sources.json": json(spec.sources), "research/decisions.json": json(spec.conflicts), "research/extraction-summary.json": json({ sourceCount: spec.sources.length, specHash: spec.hash }),
    "figures/specs.json": json(spec.figures), ".dlway/research/generation.json": json({ schemaVersion: 1, id: generationId, specHash: spec.hash, target, compilerVersion: RESEARCH_VERSIONS.compiler, templateVersion: RESEARCH_VERSIONS.template }),
    ".dlway/research/validation.json": json({ status: "static_passed", execution: "not_run", checks: ["spec", "config", "graph", "shape", "paths", "entry_points"] }),
    ".dlway/model/graph.json": json(researchGraph(architecture, config, target, spec.title)),
    ".dlway/project.json": json({ id: spec.projectId, schemaVersion: 1, name: spec.title, createdAt: spec.createdAt, updatedAt: Date.now(), assets: {}, active: {}, layout: {}, settings: {}, git: {}, activity: [], research: { sessionId: spec.sessionId, specId: spec.id, generationId } }),
    "environment.json": json({ schemaVersion: 1, target, tested: false, python: "3.11", device: "cpu", compilerVersion: "1" }),
    "data/README.md": "Full runs require explicitly bound data. Tabular native: CSV with numeric feature and label columns; browser: JSON array of rows. Images: train/validation/test class folders with exact model dimensions. Synthetic input is used only by configs/smoke.json.\n",
    "REPRODUCTION.md": `# Reproduction record\n\nSpec ${spec.hash}. Generation does not establish execution or published accuracy.\n\n${spec.assumptions.map(text => `- ${text}`).join("\n")}\n\nSmoke overrides: synthetic-v1 data, two epochs, batch size eight, CPU. Architecture is preserved. Full data remains unbound until explicitly configured.\n`,
    "CITATION.cff": `cff-version: 1.2.0\nmessage: "Cite the original sources listed in research/sources.json."\ntitle: ${JSON.stringify(spec.title)}\ntype: software\n`,
    ".gitignore": ".venv/\n__pycache__/\nnode_modules/\nruns/\n.env\n",
  };
  if (target === 'sklearn') {
    const estimator = experiment.architecture.operations[0].id;
    const value = (key: string) => 'c[' + JSON.stringify('model.' + estimator + '.' + key) + ']';
    files['src/model.py'] = 'from sklearn.linear_model import LogisticRegression\n\ndef build_estimator(c):\n    return LogisticRegression(C=' + value('C') + ', tol=' + value('tol') + ', fit_intercept=' + value('fitIntercept') + ', class_weight=(None if ' + value('classWeight') + ' == "none" else "balanced"), solver=' + value('solver') + ', max_iter=' + value('maxIter') + ', random_state=c["seed"], l1_ratio=0.0, dual=False, intercept_scaling=1, verbose=0, warm_start=False, n_jobs=None)\n';
    files['src/__init__.py'] = ''; files['src/runtime.py'] = CLASSICAL_RUNTIME; files['plot_results.py'] = NATIVE_PLOTS;
    files['requirements.txt'] = 'scikit-learn==1.9.1\nnumpy>=1.26,<3\njoblib>=1.4,<2\nmatplotlib>=3.8,<4\njsonschema>=4.20,<5\n';
    for (const command of ['train', 'evaluate', 'predict']) files[command + '.py'] = 'from src.runtime import ' + command + '\nif __name__ == "__main__":\n    ' + command + '()\n';
    files['README.md'] = '# ' + spec.title + '\n\nExplicit logistic-regression baseline; Python 3.11+ and scikit-learn 1.9.1.\n\nInstall requirements in an isolated environment, then run:\n\npython train.py --config configs/smoke.json --run-id smoke\npython evaluate.py --run-id smoke\npython plot_results.py --run-id smoke\n\nFull runs require the configured CSV, feature order, class order and paper splits. Fit runs only on training rows. Reload only checkpoints produced by your trusted generated project: joblib files can execute code when loaded.\n';
  } else if (target === "pytorch") {
    Object.assign(files, { "src/__init__.py": "", "src/model.py": nativeModel(compiled), "src/dlway_oom.py": OOM_GUARD_PY, "src/runtime.py": NATIVE_RUNTIME, "plot_results.py": NATIVE_PLOTS, "requirements.txt": "torch>=2.6,<3\nnumpy>=1.26,<3\nmatplotlib>=3.8,<4\npillow>=10.3,<13\njsonschema>=4.20,<5\n", "requirements-dev.txt": "pytest>=8,<10\n" });
    // A benchmark the running machine downloads itself: where it is, at which revision, and each file's hash (M9, §4.4).
    const source = REGISTRY.find(entry => entry.id === config.datasetSource);
    if (source?.source) {
      files["configs/dataset-source.json"] = json({ id: source.id, repo: source.source.id, revision: source.source.revision, files: source.files, columns: source.columns, classNames: source.classNames, split: source.split });
      files["requirements.txt"] += "pyarrow>=15\n";
    }
    for (const [name, functions] of Object.entries({ data: "load_data", preprocessing: "fit_preprocessing, transform", losses: "model_loss, loss_value", metrics: "metric_def", checkpoints: "save_checkpoint", reproducibility: "seed_runtime", run_events: "emit" })) files[`src/${name}.py`] = `from .runtime import ${functions}\n`;
    for (const command of ["train", "evaluate", "predict"]) files[`${command}.py`] = `from src.runtime import ${command}\nif __name__ == '__main__':\n    ${command}()\n`;
    files["README.md"] = `# ${spec.title}\n\nPython 3.11+, CPU PyTorch. Install in a new environment. CUDA installation is an explicit environment choice.\n\n\`\`\`sh\npython -m venv .venv\n# Activate .venv for your operating system.\npython -m pip install -r requirements.txt\npython train.py --config configs/smoke.json --run-id smoke\npython evaluate.py --run-id smoke --split test\npython plot_results.py --run-id smoke\n\`\`\`\n\nFor a full run, bind dataPath, features, label, classOrder and paper splits in configs/effective.json; then:\n\n\`\`\`sh\npython train.py --config configs/effective.json --run-id paper-run\npython evaluate.py --run-id paper-run --split test\npython plot_results.py --run-id paper-run\n\`\`\`\n\nPrediction: python predict.py --run-id paper-run --input numeric-tensors.json --output predictions.json. Input is an array of tensors with the model's input dimensions.\n\nSegmented training: add --segment-epochs 1 and use --resume for subsequent incomplete segments. Completed run IDs cannot be overwritten. Import runs/<id>/run.json into Research to generate editable charts. No AI credentials are needed.\n`;
  } else {
    Object.assign(files, { "src/runtime.mjs": TFJS_RUNTIME, "train.mjs": TFJS_CLI, "package.json": json({ name: "dlway-research-project", private: true, type: "module", dependencies: { "@tensorflow/tfjs": "4.22.0" }, scripts: { smoke: "node train.mjs --config configs/smoke.json --run-id smoke" } }), "README.md": `# ${spec.title}\n\nNode 22+; pure TensorFlow.js CPU runner.\n\n\`\`\`sh\nnpm install\nnode train.mjs --config configs/smoke.json --run-id smoke\n\`\`\`\n\nThis command trains, evaluates, saves and reloads the checkpoint, and writes real metrics. Full runs require an explicit JSON array dataset and configured feature/target/class/split columns in configs/effective.json.\n` });
  }
  if (target === 'tfjs') {
    files['plot_results.mjs'] = SVG_PLOTS;
    files['src/measurements.mjs'] = 'export const figureMeasurements = ' + figureMeasurements.toString() + ';\n';
    files['README.md'] += '\nEach run writes runs/<id>/run.json, binary weights, model topology, preprocessing and source measurements. Import run.json into Research. Generate standalone SVG and source JSON again with node plot_results.mjs --run-id <id>.\n';
    files['self_test.mjs'] = `import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
const id='self-test-'+Date.now();
const execution=spawnSync(process.execPath,['train.mjs','--config','configs/smoke.json','--run-id',id],{stdio:'inherit'});
if(execution.status!==0)process.exit(execution.status??1);
const run=JSON.parse(await readFile('runs/'+id+'/run.json','utf8'));
if(run.status!=='completed'||!run.predictions.length||!run.checks.length||run.checks.some(c=>!c.passed))throw new Error('Runtime validation failed');
if(run.classes.length&&run.confusion.flat().reduce((a,b)=>a+b,0)!==run.predictions.length)throw new Error('Evaluation counts disagree');
console.log('Passed real train/evaluate/checkpoint/reload and artifact validation: '+id);
`;
    files['README.md'] += '\nValidate this generated project with node self_test.mjs. This performs real smoke training and creates a separate run; it does not establish paper accuracy.\n';
  } else {
    files['self_test.py'] = `import json, subprocess, sys, time
from pathlib import Path
root=Path(__file__).resolve().parent
run_id='self-test-'+str(time.time_ns())
for command in ([sys.executable,'train.py','--config','configs/smoke.json','--run-id',run_id],[sys.executable,'evaluate.py','--run-id',run_id,'--split','test'],[sys.executable,'plot_results.py','--run-id',run_id]):
    subprocess.run(command,cwd=root,check=True)
run=json.loads((root/'runs'/run_id/'run.json').read_text(encoding='utf-8'))
assert run['status']=='completed' and run['predictions'] and run['checks'] and all(check['passed'] for check in run['checks'])
if run['classes']: assert sum(sum(row) for row in run['confusion'])==len(run['predictions'])
print('Passed real train/evaluate/checkpoint/reload and artifact validation: '+run_id)
`;
    files['README.md'] += '\nValidate this generated project with python self_test.py. This performs real smoke training and creates a separate run; it does not establish paper accuracy.\n';
  }
  files['environment-tested.json'] = json({ schemaVersion: 1, validation: 'repository-generated-project-tests', cpu: { python: '3.11.13', torch: '2.14.1', numpy: '2.4.6', matplotlib: '3.11.2', pillow: '12.3.0', jsonschema: '4.26.0', sklearn: '1.9.1', joblib: '1.6.0', tfjs: '4.22.0' }, note: 'This reference records the tested template environment. Every actual run records its own environment and checks.' });
  // A configuration edit must not retire the complete dataset previously copied
  // into this project. Include only the active data path, never unrelated files.
  if (typeof config.dataPath === 'string' && Object.hasOwn(boundFiles, config.dataPath)) {
    if (!safeProjectPath(config.dataPath) || Object.hasOwn(files, config.dataPath)) throw new Error('Choose a dataset path that does not collide with generated code or protected files.');
    files[config.dataPath] = boundFiles[config.dataPath];
    const receipt = boundFiles['research/dataset-binding.json'];
    if (receipt) { try { if (JSON.parse(receipt).dataPath === config.dataPath) files['research/dataset-binding.json'] = receipt; } catch { /* An edited invalid receipt remains a user file; it is not asserted as provenance. */ } }
  }
  validateFilePaths(files); const hashes = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([path, content]) => [path, await sha256(content)])));
  return { schemaVersion: 1, id: generationId, projectId: spec.projectId, sessionId: spec.sessionId, specId: spec.id, specHash: spec.hash, configHash: await fingerprint(config), revision: 1, compilerVersion: "1", templateVersion: "1", target, files, hashes, baseline: { ...files }, status: "commit_pending", validation: "static_passed", diagnostic: null, createdAt: Date.now() };
}
