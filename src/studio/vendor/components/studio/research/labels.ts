// Display vocabulary for the Research screens: the five stages, and the human labels and tones
// for the states the domain model stores as identifiers (session/run status, value origin,
// task and figure families). Nothing here decides behaviour — the lib/research modules do.

import type { HubTone } from "../datahub/ui/hub";
import type {
  Experiment,
  FigureSpec,
  GenerationManifest,
  GenerationTarget,
  PaperDocument,
  ResearchRun,
  ResearchSession,
  ResolvedValue,
  Scalar,
} from "@/lib/research/types";

export const STAGES = ["Sources", "Review", "Configuration", "Generate & run", "Results"] as const;
export type Stage = (typeof STAGES)[number];

export interface Meta {
  label: string;
  tone: HubTone;
}

const SESSION_STATE: Record<ResearchSession["state"], Meta> = {
  draft: { label: "Draft", tone: "neutral" },
  parsing: { label: "Parsing sources", tone: "accent" },
  extracting: { label: "Analyzing", tone: "accent" },
  reconciling: { label: "Reconciling", tone: "accent" },
  review_required: { label: "Review required", tone: "warn" },
  spec_ready: { label: "Specification ready", tone: "accent" },
  generating: { label: "Generating", tone: "accent" },
  static_validating: { label: "Validating files", tone: "accent" },
  // Generation alone never earns the success tone: nothing has executed yet.
  generated: { label: "Generated · not run", tone: "accent" },
  runtime_required: { label: "Runtime required", tone: "warn" },
  awaiting_run: { label: "Awaiting run", tone: "neutral" },
  smoke_testing: { label: "Smoke testing", tone: "accent" },
  smoke_passed: { label: "Smoke passed", tone: "success" },
  training: { label: "Training", tone: "accent" },
  evaluating: { label: "Evaluating", tone: "accent" },
  results_ready: { label: "Results ready", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  failed: { label: "Failed", tone: "danger" },
  interrupted: { label: "Interrupted", tone: "warn" },
  awaiting_credentials: { label: "Provider needed", tone: "warn" },
  budget_stopped: { label: "Budget reached", tone: "warn" },
};

export function sessionStateMeta(state: ResearchSession["state"]): Meta {
  return SESSION_STATE[state];
}

export const TARGET_LABEL: Record<GenerationTarget, string> = {
  pytorch: "Native Python / PyTorch",
  tfjs: "Browser / TensorFlow.js",
  sklearn: "Native scikit-learn baseline",
};

export const TARGET_SHORT: Record<GenerationTarget, string> = {
  pytorch: "PyTorch",
  tfjs: "TensorFlow.js",
  sklearn: "scikit-learn",
};

/** A classical experiment only compiles for scikit-learn; every other family only for the neural targets. */
export function targetSupports(target: GenerationTarget, task: Experiment["task"]): boolean {
  return (target === "sklearn") === (task === "classical_classification");
}

const TASK_LABEL: Record<Experiment["task"], string> = {
  tabular_classification: "Tabular classification",
  tabular_regression: "Tabular regression",
  image_classification: "Image classification",
  classical_classification: "Classical classification",
  unsupported: "Unsupported task",
};

export function taskLabel(task: Experiment["task"]): string {
  return TASK_LABEL[task];
}

const FIGURE_KIND_LABEL: Record<FigureSpec["kind"], string> = {
  learning_curve: "Learning curve",
  confusion_matrix: "Confusion matrix",
  method_comparison: "Method comparison",
  roc: "ROC curve",
  pr: "Precision-recall curve",
  regression_scatter: "Regression scatter",
  residuals: "Residuals",
  ablation: "Ablation",
  architecture: "Architecture diagram",
  unknown: "Unknown",
};

export const FIGURE_KINDS = Object.keys(FIGURE_KIND_LABEL) as FigureSpec["kind"][];

export function figureKindLabel(kind: FigureSpec["kind"]): string {
  return FIGURE_KIND_LABEL[kind];
}

const ORIGIN: Record<ResolvedValue["origin"], Meta> = {
  reported: { label: "Reported", tone: "accent" },
  derived: { label: "Derived", tone: "neutral" },
  "dlway-default": { label: "Default", tone: "neutral" },
  "user-override": { label: "Override", tone: "magenta" },
};

export function originMeta(origin: ResolvedValue["origin"]): Meta {
  return ORIGIN[origin];
}

const RUN_STATUS: Record<ResearchRun["status"], Meta> = {
  running: { label: "Running", tone: "accent" },
  completed: { label: "Completed", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  execution_unknown: { label: "Execution unknown", tone: "warn" },
};

export function runStatusMeta(status: ResearchRun["status"]): Meta {
  return RUN_STATUS[status];
}

const VALIDATION: Record<GenerationManifest["validation"], Meta> = {
  not_run: { label: "Not validated", tone: "neutral" },
  // Static checks read the files; they do not execute them.
  static_passed: { label: "Static checks passed", tone: "accent" },
  smoke_passed: { label: "Smoke passed", tone: "success" },
  failed: { label: "Validation failed", tone: "danger" },
};

export function validationMeta(validation: GenerationManifest["validation"]): Meta {
  return VALIDATION[validation];
}

const DOCUMENT_STATUS: Record<PaperDocument["status"], Meta> = {
  parsing: { label: "Parsing", tone: "accent" },
  ready: { label: "Ready", tone: "success" },
  needs_ocr: { label: "Needs OCR", tone: "warn" },
  failed: { label: "Failed", tone: "danger" },
};

export function documentStatusMeta(status: PaperDocument["status"]): Meta {
  return DOCUMENT_STATUS[status];
}

export function sourceBadge(source: PaperDocument["source"]): string {
  return source === "arxiv" ? "AX" : source === "manual" ? "TX" : "PDF";
}

/** Values as the config files write them: `0.001`, `"adam"`, `["a","b"]`, `null`. */
export function formatScalar(value: Scalar | undefined): string {
  return value === undefined ? "-" : JSON.stringify(value);
}

/** A `structure.*` conflict candidate carries its claim as a JSON string. */
export function formatCandidateValue(path: string, value: Scalar): string {
  if (path.startsWith("structure.") && typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value));
    } catch {
      return value;
    }
  }
  return formatScalar(value);
}

export function shortHash(hash: string, length = 10): string {
  return hash.length > length ? `${hash.slice(0, length)}…` : hash;
}

/** Run and generation ids are `prefix-<uuid>`; the tail is what tells two apart at a glance. */
export function shortId(id: string): string {
  return id.slice(-8);
}

export function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatMetricValue(value: number): string {
  return value.toPrecision(5);
}
