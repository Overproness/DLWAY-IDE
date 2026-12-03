// Generates a downloadable Python fine-tuning script (transformers + PEFT LoRA + datasets) for a
// Hugging Face Hub model — the export half of the fine-tuning feature, for models that cannot run real
// backprop in the browser (see lib/fineTune/plan.ts). The person runs it elsewhere (Colab, a local
// GPU box, a cloud notebook); DLWAY does not.
//
// Scoped to the two most common fine-tuning targets: text classification
// (AutoModelForSequenceClassification) and causal-LM / instruction tuning (AutoModelForCausalLM).
// Other pipeline tasks still get a working script (classification template) with a comment flagging
// that the model / head setup may need hand adjustment, rather than no script at all.
//
// What the script does, so that its numbers can be trusted:
//   - validates on the data's own "split" column when it has one, otherwise on 10% held out — from
//     every class for a classifier, so a sorted file is not validated on its last class only;
//   - pads each batch to its longest text (not to a fixed length) and cuts texts at MAX_LENGTH;
//   - adapts the attention layers the model's architecture names (LoRA `target_modules`), and says
//     what it adapted when it does not know the architecture;
//   - reports accuracy and macro-F1 for a classifier, and loss for a language model, each epoch, and
//     keeps the best epoch.

import type { HFModelSelection } from "@/lib/ml/huggingFacePipeline";

export interface HFFineTuneOptions {
  epochs: number;
  batchSize: number;
  learningRate: number;
  loraR: number;
  loraAlpha: number;
  loraDropout: number;
  /** CSV file the script expects alongside itself — see ScriptGenPanel's zip bundling. */
  datasetFileName: string;
  textColumn: string;
  /** Present for classification tasks; absent for causal-LM/text-generation (next-token target is the text column itself). */
  labelColumn?: string;
  classNames?: string[];
  outputDir: string;
  /** The Hub's `model_type` for the model ("distilbert", "llama", …): which attention layers LoRA adapts. */
  modelType?: string | null;
  /** Longest text, in tokens; longer ones are cut. Defaults to 256 for classification and 512 for a language model. */
  maxLength?: number;
  /** A column of the CSV that says "train" or "val" for each row. Absent: the script holds out 10%. */
  splitColumn?: string;
  /** "auto" trains in half precision when a CUDA GPU is there; "off" never does. Default "auto". */
  mixedPrecision?: "auto" | "off";
  /** The layers LoRA adapts, when the person named them; otherwise the architecture's own attention layers. */
  targetModules?: string[];
  /** Written to run as a background job on a kernel DLWAY started (lib/fineTune/kernel): it reports each step and epoch as a line of
   *  `metrics.jsonl`, stops when a `STOP` file appears, keeps its checkpoints apart from the adapter, and writes the adapter and a short note on using it. */
  kernel?: boolean;
  /** What a kernel run does when the GPU runs out of memory (lib/training/oom): "same-numbers" (the default) redoes the step with smaller pieces of the same
   *  batch and turns on activation checkpointing, so every update is the one it would have been; "allow-precision-change" may also drop to half precision, which
   *  changes the numbers; "off" lets the run fail as it always did. Only a kernel run has it. */
  oomRecovery?: "same-numbers" | "allow-precision-change" | "off";
  /** Rows in each forward and backward pass to start with (a split an earlier run on this GPU finished at). The batch an update sees is still `batchSize`. */
  microBatch?: number;
}

const CAUSAL_LM_TASKS = new Set(["text-generation", "summarization", "translation", "fill-mask"]);

export function isCausalLM(task: string): boolean {
  return CAUSAL_LM_TASKS.has(task);
}

/** The projection layers LoRA adapts for a Hub `model_type`; null when the architecture is not one DLWAY knows
 *  (PEFT then falls back to its own default for the architecture, if it has one). */
const TARGET_MODULES: Record<string, string[]> = {
  distilbert: ["q_lin", "v_lin"],
  bert: ["query", "value"],
  roberta: ["query", "value"],
  xlm_roberta: ["query", "value"],
  electra: ["query", "value"],
  deberta: ["query_proj", "value_proj"],
  deberta_v2: ["query_proj", "value_proj"],
  albert: ["query", "value"],
  gpt2: ["c_attn"],
  gpt_neo: ["q_proj", "v_proj"],
  gptj: ["q_proj", "v_proj"],
  gpt_neox: ["query_key_value"],
  falcon: ["query_key_value"],
  bloom: ["query_key_value"],
  opt: ["q_proj", "v_proj"],
  llama: ["q_proj", "v_proj"],
  mistral: ["q_proj", "v_proj"],
  mixtral: ["q_proj", "v_proj"],
  qwen2: ["q_proj", "v_proj"],
  gemma: ["q_proj", "v_proj"],
  gemma2: ["q_proj", "v_proj"],
  phi: ["q_proj", "v_proj"],
  phi3: ["qkv_proj"],
  t5: ["q", "v"],
  mt5: ["q", "v"],
  bart: ["q_proj", "v_proj"],
  marian: ["q_proj", "v_proj"],
  pegasus: ["q_proj", "v_proj"],
};

export function loraTargetModules(modelType: string | null | undefined): string[] | null {
  return (modelType && TARGET_MODULES[modelType.toLowerCase().replace(/-/g, "_")]) || null;
}

/** A length, in tokens, that fits about 95% of the texts, for MAX_LENGTH: estimated from word counts
 *  (a token is about three-quarters of a word), rounded up to a multiple of 16, within 32 to 512. */
export function suggestMaxLength(texts: readonly unknown[]): number {
  const counts: number[] = [];
  const step = Math.max(1, Math.floor(texts.length / 2000));
  for (let i = 0; i < texts.length; i += step) {
    const text = String(texts[i] ?? "").trim();
    if (text) counts.push(Math.ceil(text.split(/\s+/).length / 0.75) + 2);
  }
  if (counts.length === 0) return 128;
  counts.sort((a, b) => a - b);
  const p95 = counts[Math.max(0, Math.ceil(counts.length * 0.95) - 1)];
  return Math.min(512, Math.max(32, Math.ceil(p95 / 16) * 16));
}

const py = (value: string) => JSON.stringify(value);

// ── The kernel mode ──────────────────────────────────────────────────────────
// What the script adds when DLWAY runs it as a background job on a kernel. Everything it reports is one JSON object per line of
// metrics.jsonl, which DLWAY reads a little at a time (lib/fineTune/kernel/protocol.ts says what each line means).

/** Whether the script carries the out-of-memory guard (lib/training/oom): a kernel run does, unless the person switched it off. */
export function recovering(options: Pick<HFFineTuneOptions, "kernel" | "oomRecovery">): boolean {
  return !!options.kernel && options.oomRecovery !== "off";
}

/** The guard: the object that redoes a step smaller when the GPU runs out of memory, and the Trainer that uses it. Written after the model has its adapter,
 *  since turning on activation checkpointing touches the model. `dlway_oom.py` is the file DLWAY sends beside this script. */
function kernelGuard(options: HFFineTuneOptions): string[] {
  if (!recovering(options)) return [];
  const micro = Math.max(1, Math.min(options.batchSize, Math.floor(options.microBatch ?? options.batchSize)));
  return [
    "# If the GPU runs out of memory, the same step is redone in smaller pieces (dlway_oom.py): the rows in a step stay the same, so the update does too.",
    "import dlway_oom",
    'OOM_STATE_FILE = "oom_state.json"',
    'RESUME = "--resume" in sys.argv  # the runner restarts the script with this after a memory error that needed a new process',
    "",
    "def dlway_enable_checkpointing():",
    "    base = model.get_base_model() if hasattr(model, 'get_base_model') else model",
    '    base.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})',
    "    base.enable_input_require_grads()  # without this the LoRA weights get no gradient under checkpointing",
    "",
    "dlway_guard = dlway_oom.OomGuard(",
    '    lambda event: dlway_note(event["kind"], **{key: value for key, value in event.items() if key != "kind"}),',
    `    effective_batch=${options.batchSize},`,
    `    micro_batch=${micro},`,
    `    policy={"precision": ${JSON.stringify(options.oomRecovery === "allow-precision-change" ? "allowed" : "never")}},`,
    '    hooks={"checkpointing": dlway_enable_checkpointing},',
    "    state_path=OOM_STATE_FILE,",
    ")",
    "if RESUME:",
    "    dlway_guard.load_state_dict(dlway_oom.OomGuard.load_state_file(OOM_STATE_FILE))",
    "",
  ];
}

function kernelPreamble(): string[] {
  return [
    'CHECKPOINT_DIR = "checkpoints"',
    'METRICS_FILE = "metrics.jsonl"  # one JSON object per line: what DLWAY reads to show the run',
    'STOP_FILE = "STOP"  # DLWAY creates this file to ask the run to stop after the current step',
    "",
    "def dlway_note(kind, **fields):",
    '    with open(METRICS_FILE, "a", encoding="utf-8") as handle:',
    '        handle.write(json.dumps({"kind": kind, "t": time.time(), **fields}) + "\\n")',
    "",
    "class DlwayCallback(TrainerCallback):",
    "    def __init__(self):",
    "        self.losses = []",
    "        self.reporting = True  # switched off once training is over, so the evaluation made afterwards is not taken for another epoch",
    "",
    "    def on_train_begin(self, args, state, control, **kwargs):",
    '        dlway_note("stage", stage="training", message="Training", maxSteps=int(state.max_steps), totalEpochs=int(round(args.num_train_epochs)))',
    "",
    "    def on_log(self, args, state, control, logs=None, **kwargs):",
    '        if self.reporting and logs and "loss" in logs:',
    '            self.losses.append(float(logs["loss"]))',
    '            dlway_note("step", step=int(state.global_step), maxSteps=int(state.max_steps), epoch=float(state.epoch or 0), loss=float(logs["loss"]), learningRate=logs.get("learning_rate"))',
    "",
    "    def on_evaluate(self, args, state, control, metrics=None, **kwargs):",
    "        if not self.reporting or state.global_step <= 0:",
    "            return  # the evaluations made before and after training are reported on their own",
    "        metrics = metrics or {}",
    "        loss = sum(self.losses) / len(self.losses) if self.losses else None",
    "        self.losses = []",
    '        dlway_note("epoch", epoch=int(round(state.epoch or 0)), totalEpochs=int(round(args.num_train_epochs)), loss=loss, valLoss=metrics.get("eval_loss"), valAccuracy=metrics.get("eval_accuracy"), valMacroF1=metrics.get("eval_macro_f1"))',
    "",
    "    def on_step_end(self, args, state, control, **kwargs):",
    "        if os.path.exists(STOP_FILE):",
    "            control.should_training_stop = True",
    "        return control",
  ];
}

function kernelRowsAndBaseline(classify: boolean): string[] {
  if (!classify) return ['dlway_note("rows", train=int(len(train_df)), val=int(len(eval_df)), classNames=[])'];
  return [
    'dlway_note("rows", train=int(len(train_df)), val=int(len(eval_df)), classNames=label_names)',
    "# What always answering the most common class scores on the validation rows: the bar a tuned model has to clear.",
    'counts = train_df["label"].value_counts()',
    "majority = int(counts.idxmax())",
    "prior = (counts / counts.sum()).to_dict()",
    'baseline_loss = float(-np.mean([np.log(max(prior.get(int(c), 0.0), 1e-12)) for c in eval_df["label"]]))',
    "baseline_confusion = [[0] * len(label_names) for _ in label_names]",
    'for c in eval_df["label"]:',
    "    baseline_confusion[int(c)][majority] += 1",
    'dlway_note("baseline", accuracy=float((eval_df["label"] == majority).mean()), loss=baseline_loss, confusion=baseline_confusion)',
  ];
}

/** The part that runs: train, say how it ended, save the adapter with a note on using it, and say it is done. A failure is reported
 *  in the same file, so DLWAY can show why a run stopped even when nobody was watching. */
function kernelMain(modelId: string, classify: boolean, options: HFFineTuneOptions): string[] {
  const lines = [
    'if __name__ == "__main__":',
    "    try:",
  ];
  if (!classify) {
    lines.push("        # The language model's own loss before any tuning: what the tuned loss is compared with.");
    lines.push("        before = trainer.evaluate()");
    lines.push('        dlway_note("baseline", loss=float(before["eval_loss"]))');
  }
  lines.push(
    ...(recovering(options)
      ? [
          "        # A run restarted after a memory error (exit code 3) goes on from its last epoch's checkpoint, at the split the guard had reached.",
          '        has_checkpoint = os.path.isdir(CHECKPOINT_DIR) and any(name.startswith("checkpoint-") for name in os.listdir(CHECKPOINT_DIR))',
          "        trainer.train(resume_from_checkpoint=True if RESUME and has_checkpoint else None)",
        ]
      : ["        trainer.train()"]),
    "        dlway_callback.reporting = False",
    "        stopped = os.path.exists(STOP_FILE)",
    "        final = trainer.evaluate()",
    "        print(final)",
    "        best_epoch = None",
    "        if trainer.state.best_model_checkpoint:",
    '            best_step = int(str(trainer.state.best_model_checkpoint).rsplit("-", 1)[-1])',
    "            for entry in trainer.state.log_history:",
    '                if entry.get("step") == best_step and "eval_loss" in entry:',
    '                    best_epoch = int(round(entry.get("epoch") or 0))',
    '        result = {"bestEpoch": best_epoch, "loss": final.get("eval_loss"), "stopped": stopped}',
    ...(recovering(options) ? ['        result["finalSettings"] = dlway_guard.settings()'] : []),
  );
  if (classify) {
    lines.push(
      '        result["accuracy"] = final.get("eval_accuracy")',
      '        result["macroF1"] = final.get("eval_macro_f1")',
      "        predicted = trainer.predict(eval_ds)",
      "        guesses = np.argmax(predicted.predictions, axis=-1)",
      "        labels = predicted.label_ids",
      '        result["confusion"] = [[int(((labels == a) & (guesses == p)).sum()) for p in range(len(label_names))] for a in range(len(label_names))]',
    );
  }
  lines.push(
    '        dlway_note("stage", stage="saving", message="Saving the adapter")',
    "        trainer.save_model(OUTPUT_DIR)",
    "        tokenizer.save_pretrained(OUTPUT_DIR)",
    '        if os.path.exists(os.path.join(OUTPUT_DIR, "training_args.bin")):',
    '            os.remove(os.path.join(OUTPUT_DIR, "training_args.bin"))  # a pickle of the settings: not part of the adapter, and not something to load',
    '        with open(os.path.join(OUTPUT_DIR, "README.md"), "w", encoding="utf-8") as note:',
    '            note.write(ADAPTER_README)',
    "        shutil.rmtree(CHECKPOINT_DIR, ignore_errors=True)  # the adapter is what is kept; the checkpoints only made the best epoch possible",
    '        dlway_note("result", **result)',
    '        dlway_note("saved", files=[{"name": name, "size": os.path.getsize(os.path.join(OUTPUT_DIR, name))} for name in sorted(os.listdir(OUTPUT_DIR)) if os.path.isfile(os.path.join(OUTPUT_DIR, name))])',
    '        dlway_note("done")',
    ...(recovering(options)
      ? [
          "    except SystemExit:",
          "        raise  # exit code 3 asks the runner for a restart from the last checkpoint: it is not a failure",
          "    except dlway_oom.RecoveryFailed as error:",
          '        dlway_note("error", message=str(error)[:600], detail=json.dumps(error.diagnosis)[:3000])',
          "        raise",
          "    except BaseException as error:",
          "        dlway_guard.handle_uncaught(error)  # a memory error that got past the guard (the optimizer's) asks for a restart, and does not return",
        ]
      : ["    except BaseException as error:"]),
    '        dlway_note("error", message=str(error)[:600] or error.__class__.__name__, detail=traceback.format_exc()[-3000:])',
    "        raise",
  );
  return [
    ...adapterReadme(modelId, classify),
    "",
    ...lines,
  ];
}

/** The note saved beside the adapter: how to use it, since DLWAY cannot run it. Written as a Python string literal (JSON's escapes are Python's),
 *  with the class names put in when the script runs, since the script may only learn them from the data. */
function adapterReadme(modelId: string, classify: boolean): string[] {
  const load = classify
    ? [
        "from transformers import AutoModelForSequenceClassification, AutoTokenizer",
        "from peft import PeftModel",
        "",
        "LABELS = __CLASSES__  # the order the model answers in",
        'ADAPTER = "."  # this folder',
        "tokenizer = AutoTokenizer.from_pretrained(ADAPTER)",
        `base = AutoModelForSequenceClassification.from_pretrained("${modelId}", num_labels=len(LABELS), id2label=dict(enumerate(LABELS)), label2id={name: i for i, name in enumerate(LABELS)})`,
        "model = PeftModel.from_pretrained(base, ADAPTER)",
      ]
    : [
        "from transformers import AutoModelForCausalLM, AutoTokenizer",
        "from peft import PeftModel",
        "",
        'ADAPTER = "."  # this folder',
        "tokenizer = AutoTokenizer.from_pretrained(ADAPTER)",
        `base = AutoModelForCausalLM.from_pretrained("${modelId}")`,
        "model = PeftModel.from_pretrained(base, ADAPTER)",
      ];
  const text = [
    `# LoRA adapter for ${modelId}`,
    "",
    "Made by DLWAY on a kernel. This folder is an adapter: it holds only the weights LoRA trained, so it needs the base model to run.",
    "",
    "Use it with PEFT, in a Python environment that has transformers and peft:",
    "",
    "```python",
    ...load,
    "```",
    "",
  ].join("\n");
  return [`ADAPTER_README = ${JSON.stringify(text)}${classify ? '.replace("__CLASSES__", json.dumps(label_names))' : ""}`];
}

export function generateHFFineTuneScript(selection: HFModelSelection, options: HFFineTuneOptions): string {
  const causal = isCausalLM(selection.task);
  const classify = !causal;
  const named = options.targetModules && options.targetModules.length > 0 ? options.targetModules : null;
  const targets = named ?? loraTargetModules(options.modelType);
  const maxLength = options.maxLength ?? (causal ? 512 : 256);
  const lines: string[] = [];

  lines.push("#!/usr/bin/env python3");
  lines.push(`"""Fine-tunes ${selection.modelId} (task: ${selection.task}) with LoRA, generated by DLWAY."""`);
  if (classify && !options.labelColumn) {
    lines.push(`# NOTE: task "${selection.task}" isn't one of DLWAY's two built-in templates`);
    lines.push("# (text-classification / causal-LM). This defaults to the classification");
    lines.push("# template. Check the model/head setup below before running.");
  }
  lines.push("");
  if (options.kernel) lines.push("import json, os, shutil, sys, time, traceback");
  if (recovering(options)) {
    lines.push('if sys.platform != "win32":');
    lines.push('    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")  # before torch loads: fewer failures from a fragmented GPU');
  }
  lines.push("import numpy as np");
  lines.push("import pandas as pd");
  lines.push("import torch");
  lines.push("from datasets import Dataset");
  if (causal) {
    lines.push(`from transformers import AutoModelForCausalLM, AutoTokenizer, TrainingArguments, Trainer, DataCollatorForLanguageModeling${options.kernel ? ", TrainerCallback" : ""}`);
  } else {
    lines.push(`from transformers import AutoModelForSequenceClassification, AutoTokenizer, TrainingArguments, Trainer, DataCollatorWithPadding${options.kernel ? ", TrainerCallback" : ""}`);
  }
  lines.push("from peft import LoraConfig, get_peft_model, TaskType");
  lines.push("");
  lines.push(`MODEL_ID = ${py(selection.modelId)}`);
  lines.push(`DATASET_PATH = ${py(options.datasetFileName)}`);
  lines.push(`TEXT_COLUMN = ${py(options.textColumn)}`);
  if (classify) {
    lines.push(`LABEL_COLUMN = ${py(options.labelColumn ?? "label")}`);
    lines.push(`CLASS_NAMES = ${JSON.stringify(options.classNames ?? [])}`);
  }
  lines.push(`SPLIT_COLUMN = ${options.splitColumn ? py(options.splitColumn) : "None"}  # a column of "train" / "val"; None holds out 10%`);
  lines.push(`MAX_LENGTH = ${maxLength}  # longer texts are cut here; each batch is padded only to its own longest text`);
  lines.push(`OUTPUT_DIR = ${py(options.outputDir)}`);
  if (options.kernel) lines.push(...kernelPreamble());
  lines.push("");
  if (options.kernel) lines.push('dlway_note("stage", stage="loading", message="Reading the data and loading " + MODEL_ID)');
  lines.push("tokenizer = AutoTokenizer.from_pretrained(MODEL_ID)");
  lines.push("if tokenizer.pad_token is None:");
  lines.push("    tokenizer.pad_token = tokenizer.eos_token or tokenizer.unk_token");
  lines.push("");
  lines.push("df = pd.read_csv(DATASET_PATH)");
  lines.push("df = df.dropna(subset=[TEXT_COLUMN])");

  if (classify) {
    lines.push("label_names = CLASS_NAMES or sorted(df[LABEL_COLUMN].astype(str).unique().tolist())");
    lines.push("label2id = {name: i for i, name in enumerate(label_names)}");
    lines.push('df["label"] = df[LABEL_COLUMN].astype(str).map(label2id)');
    lines.push('df = df.dropna(subset=["label"])  # a label that is not one of the classes cannot be learned');
    lines.push('df["label"] = df["label"].astype(int)');
  }
  lines.push("");
  lines.push("if SPLIT_COLUMN:");
  lines.push('    train_df = df[df[SPLIT_COLUMN].astype(str) == "train"]');
  lines.push('    eval_df = df[df[SPLIT_COLUMN].astype(str) == "val"]');
  lines.push("else:");
  if (classify) {
    lines.push("    # Hold out 10% from every class, so a file sorted by class is not validated on its last class only.");
    lines.push("    eval_index = []");
    lines.push('    for _, group in df.groupby("label"):');
    lines.push("        if len(group) > 1:");
    lines.push("            eval_index.extend(group.sample(max(1, round(len(group) * 0.1)), random_state=42).index)");
    lines.push("    eval_df = df.loc[eval_index]");
    lines.push("    train_df = df.drop(eval_index)");
  } else {
    lines.push("    eval_df = df.sample(frac=0.1, random_state=42)");
    lines.push("    train_df = df.drop(eval_df.index)");
  }
  lines.push('print(f"{len(train_df)} rows to train on, {len(eval_df)} to validate on")');
  if (options.kernel) lines.push(...kernelRowsAndBaseline(classify));
  lines.push("");
  lines.push("def tokenize(batch):");
  lines.push("    return tokenizer(batch[TEXT_COLUMN], truncation=True, max_length=MAX_LENGTH)");
  lines.push("");
  const columns = classify ? "[TEXT_COLUMN, \"label\"]" : "[TEXT_COLUMN]";
  lines.push(`columns = ${columns}`);
  lines.push("train_ds = Dataset.from_pandas(train_df[columns], preserve_index=False).map(tokenize, batched=True, remove_columns=[TEXT_COLUMN])");
  lines.push("eval_ds = Dataset.from_pandas(eval_df[columns], preserve_index=False).map(tokenize, batched=True, remove_columns=[TEXT_COLUMN])");
  lines.push("");

  if (causal) {
    lines.push("model = AutoModelForCausalLM.from_pretrained(MODEL_ID)");
  } else {
    lines.push("model = AutoModelForSequenceClassification.from_pretrained(");
    lines.push("    MODEL_ID, num_labels=len(label_names), id2label={i: n for i, n in enumerate(label_names)}, label2id=label2id,");
    lines.push(")");
  }
  lines.push("lora_config = LoraConfig(");
  lines.push(`    r=${options.loraR}, lora_alpha=${options.loraAlpha}, lora_dropout=${options.loraDropout},`);
  lines.push(`    task_type=TaskType.${causal ? "CAUSAL_LM" : "SEQ_CLS"},`);
  if (targets) lines.push(`    target_modules=${JSON.stringify(targets)},  # ${named ? "the layers named in the model graph" : `the attention layers of a ${options.modelType} model`}`);
  else lines.push("    # target_modules is left to PEFT, which knows the common architectures. If it stops with an error naming it,");
  if (!targets) lines.push("    # name the model's attention projection layers as target_modules (many use q_proj and v_proj).");
  lines.push(")");
  lines.push("model = get_peft_model(model, lora_config)");
  lines.push("model.print_trainable_parameters()");
  lines.push("");
  if (options.kernel) lines.push(...kernelGuard(options));

  if (classify) {
    lines.push("def compute_metrics(eval_pred):");
    lines.push("    logits, labels = eval_pred");
    lines.push("    predictions = np.argmax(logits, axis=-1)");
    lines.push("    f1s = []");
    lines.push("    for c in range(len(label_names)):");
    lines.push("        tp = int(((predictions == c) & (labels == c)).sum())");
    lines.push("        fp = int(((predictions == c) & (labels != c)).sum())");
    lines.push("        fn = int(((predictions != c) & (labels == c)).sum())");
    lines.push("        precision = tp / (tp + fp) if tp + fp else 0.0");
    lines.push("        recall = tp / (tp + fn) if tp + fn else 0.0");
    lines.push("        f1s.append(2 * precision * recall / (precision + recall) if precision + recall else 0.0)");
    lines.push('    return {"accuracy": float((predictions == labels).mean()), "macro_f1": float(np.mean(f1s))}');
    lines.push("");
  }

  lines.push("training_args = TrainingArguments(");
  lines.push(options.kernel ? "    output_dir=CHECKPOINT_DIR,  # the checkpoints stay here; only the adapter goes to OUTPUT_DIR" : "    output_dir=OUTPUT_DIR,");
  lines.push(`    num_train_epochs=${options.epochs},`);
  lines.push(`    per_device_train_batch_size=${options.batchSize},`);
  lines.push(`    per_device_eval_batch_size=${options.batchSize},`);
  if (recovering(options)) lines.push("    gradient_accumulation_steps=1,  # a step is one optimizer step: a split redoes it whole, with the same rows");
  lines.push(`    learning_rate=${options.learningRate},`);
  lines.push('    eval_strategy="epoch",');
  lines.push('    save_strategy="epoch",');
  lines.push("    load_best_model_at_end=True,  # the best epoch is the one kept");
  lines.push(`    metric_for_best_model=${classify ? '"macro_f1"' : '"eval_loss"'},`);
  lines.push(`    greater_is_better=${classify ? "True" : "False"},`);
  lines.push("    save_total_limit=2,");
  // A run of a few steps an epoch still reports its loss each epoch: log about four times an epoch, at most every tenth step.
  lines.push(options.kernel ? `    logging_steps=max(1, min(10, len(train_ds) // ${options.batchSize * 4})),` : "    logging_steps=10,");
  if ((options.mixedPrecision ?? "auto") === "auto") lines.push("    fp16=torch.cuda.is_available(),  # half precision on a CUDA GPU; full precision elsewhere");
  lines.push("    report_to=[],");
  lines.push(")");
  lines.push("");
  if (options.kernel) {
    lines.push("dlway_callback = DlwayCallback()");
    lines.push("");
  }
  lines.push(`${recovering(options) ? "DlwayTrainer = dlway_oom.make_trainer_class(Trainer)\n" : ""}trainer = ${recovering(options) ? "DlwayTrainer" : "Trainer"}(`);
  lines.push("    model=model,");
  lines.push("    args=training_args,");
  lines.push("    train_dataset=train_ds,");
  lines.push("    eval_dataset=eval_ds,");
  lines.push(causal ? "    data_collator=DataCollatorForLanguageModeling(tokenizer=tokenizer, mlm=False)," : "    data_collator=DataCollatorWithPadding(tokenizer=tokenizer),");
  if (classify) lines.push("    compute_metrics=compute_metrics,");
  if (options.kernel) lines.push("    callbacks=[dlway_callback],");
  lines.push(")");
  if (recovering(options)) lines.push("trainer.dlway_guard = dlway_guard");
  lines.push("");
  if (options.kernel) {
    lines.push(...kernelMain(selection.modelId, classify, options));
  } else {
    lines.push('if __name__ == "__main__":');
    lines.push("    trainer.train()");
    lines.push("    print(trainer.evaluate())");
    lines.push("    trainer.save_model(OUTPUT_DIR)");
    lines.push("    tokenizer.save_pretrained(OUTPUT_DIR)");
    lines.push('    print(f"Saved the fine-tuned adapter to {OUTPUT_DIR}")');
  }

  return lines.join("\n");
}

export function generateHFRequirementsTxt(): string {
  return ["transformers>=4.44", "peft>=0.12", "datasets>=2.20", "accelerate>=0.33", "pandas>=2.0", "numpy", "torch>=2.2", ""].join("\n");
}

/** The script as a Jupyter notebook, which Colab opens: install the requirements, make sure the dataset is
 *  there, then the script. DLWAY cannot open Colab for the person; this is the file to upload to it. */
export function generateHFFineTuneNotebook(script: string, options: { modelId: string; task: string; datasetFileName: string }): string {
  const source = (text: string): string[] => text.split("\n").map((line, index, all) => (index < all.length - 1 ? `${line}\n` : line));
  const markdown = (text: string) => ({ cell_type: "markdown", metadata: {}, source: source(text) });
  const code = (text: string) => ({ cell_type: "code", metadata: {}, execution_count: null, outputs: [], source: source(text) });
  const notebook = {
    cells: [
      markdown(
        [
          `# Fine-tune ${options.modelId}`,
          "",
          `Written by DLWAY for the task *${options.task}*. DLWAY did not run it. Use a GPU runtime (in Colab: Runtime → Change runtime type).`,
          "",
          `1. Run the first cell to install the requirements.`,
          `2. Run the second to bring in \`${options.datasetFileName}\`, the dataset, from the zip DLWAY made.`,
          "3. Run the third to fine-tune. The adapter is saved to the output folder named in it.",
        ].join("\n"),
      ),
      code("%pip install -q transformers peft datasets accelerate pandas numpy torch"),
      code(
        [
          "import os",
          `if not os.path.exists(${py(options.datasetFileName)}):`,
          "    try:",
          "        from google.colab import files",
          `        print("Choose ${options.datasetFileName} from the zip DLWAY made.")`,
          "        files.upload()",
          "    except ImportError:",
          `        raise SystemExit("Put ${options.datasetFileName} next to this notebook.")`,
        ].join("\n"),
      ),
      code(script),
    ],
    metadata: { kernelspec: { display_name: "Python 3", language: "python", name: "python3" }, language_info: { name: "python" }, accelerator: "GPU" },
    nbformat: 4,
    nbformat_minor: 4,
  };
  return JSON.stringify(notebook, null, 1);
}
