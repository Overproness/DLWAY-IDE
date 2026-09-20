// Frozen ML Studio run-directory contract, shared by every module that
// reads or writes ML Studio artifacts (Visual Model Builder, Model
// Serving, Model Monitoring, Experiment Tracker, AutoML).
//
// These paths/filenames mirror the *actual* literals in
// src-tauri/src/domain/ai/ml_studio.rs and scripts/ml/train_classifier.py
// — verified against that code, not assumed. If ml_studio.rs ever renames
// one of these files, this module must be updated to match (never the
// other way around: ml_studio.rs is the source of truth).

/** Workspace-relative ML Studio root: `<root>/.dlway/ml`. */
export const ML_DIR = '.dlway/ml';
export const RUNS_DIR = `${ML_DIR}/runs`;
/** Custom model `.py` files live here — ml_studio_train enforces this on the Rust side. */
export const MODELS_DIR = `${ML_DIR}/models`;
export const DATA_DIR = `${ML_DIR}/data`;
export const SCRIPTS_DIR = `${ML_DIR}/scripts`;

/** Files inside `<root>/.dlway/ml/runs/<run_id>/`. */
export const RUN_FILES = {
    /** Live-updated during training; also the terminal record if training finished normally. */
    liveMetrics: 'live_metrics.json',
    /** Written once at the end of a successful run (superset of live_metrics.json's final state). */
    metrics: 'metrics.json',
    /** Best checkpoint's inference-ready weights + feature/class metadata. */
    model: 'model.pt',
    /** Full training state (model + optimizer + history) for resuming. */
    checkpoint: 'checkpoint.pt',
    /** Config + dataset shape snapshot captured at run start. */
    experiment: 'experiment.json',
    configSnapshot: 'config_snapshot.json',
} as const;

export type MlRunStatus = 'training' | 'done' | 'failed' | 'cancelled';

export interface MlLiveMetrics {
    status: MlRunStatus;
    run_id: string;
    total_epochs: number;
    current_epoch: number;
    lr: number;
    device: string;
    best_val_acc: number | null;
    best_val_loss: number | null;
    best_epoch?: number;
    stale_epochs?: number;
    early_stop_patience?: number;
    early_stop: boolean;
    early_stopped?: boolean;
    error?: string;
    history: Array<{
        epoch: number;
        train_loss: number;
        val_loss: number;
        val_acc: number;
        lr: number;
        samples_per_sec: number;
        gpu_mem_mb: number | null;
        epoch_secs: number;
    }>;
}

/** `model_source`/`model_path` fields on MlStudioConfig (ml_studio.rs). */
export type MlModelSource = 'builtin' | 'file';

export interface CustomModelValidation {
    ok: boolean;
    error?: string;
    params?: number;
}
