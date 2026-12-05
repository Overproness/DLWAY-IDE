// Model Builder's classical algorithms trained natively (docs/native-port/02 section C). The Builder still writes the
// website's training script (classicalCodeGenerator.ts); when the run comes from the Builder's own Train, the desktop
// runner hands the same rows and settings to Rust (domain/ml/classical), which reproduces that script exactly
// (scripts/parity/classical.mjs: every algorithm, identical reports), and treats its report as the script's
// `dlway.reportMetrics`. Edited code, or anything Rust cannot run, still runs as JavaScript.
import { invoke } from '@tauri-apps/api/core';
import type { RunDataset, RunExtras } from '@/lib/studio/runConsole';

const CLASSICAL = new Set(['linear_regression', 'logistic_regression', 'decision_tree', 'random_forest', 'adaboost', 'gradient_boosting', 'knn', 'kmeans', 'naive_bayes', 'svm', 'density_estimation']);

/** Set to "off" in the frame's storage to train classical models in the page as the website does. */
export const NATIVE_CLASSICAL_KEY = 'dlway.classical.native';

interface DesignNode {
    type?: string;
    config?: Record<string, unknown>;
}

export interface NativeClassicalJob {
    algorithm: string;
    params: Record<string, unknown>;
    targetColumn: string | null;
    excluded: string[];
    seed: number | null;
}

const constant = (code: string, name: string): unknown => {
    const match = new RegExp(`^const ${name} = (.+);\\s*$`, 'm').exec(code);
    if (!match) return undefined;
    try {
        return JSON.parse(match[1]);
    } catch {
        return undefined;
    }
};

/** What Rust needs to train this run natively, or null when it should run as the script. */
export function nativeClassicalJob(code: string, extras: RunExtras | undefined): NativeClassicalJob | null {
    try {
        if (localStorage.getItem(NATIVE_CLASSICAL_KEY) === 'off') return null;
    } catch {
        /* storage unavailable: native */
    }
    const context = extras?.context as { source?: string; design?: { nodes?: DesignNode[] } } | null | undefined;
    if (context?.source !== 'builder') return null;
    const node = context.design?.nodes?.find((n) => n.type && CLASSICAL.has(n.type));
    if (!node?.type) return null;
    // The script states what it was generated with: the resolved target, the excluded columns and the seed.
    const target = constant(code, 'targetHeader');
    const excluded = constant(code, '__mlSchemaExcluded');
    const seed = constant(code, '__SEED');
    if (!/const __SEED = \d+;/.test(code)) return null;
    return {
        algorithm: node.type,
        params: node.config ?? {},
        targetColumn: typeof target === 'string' ? target : null,
        excluded: Array.isArray(excluded) ? excluded.filter((v): v is string => typeof v === 'string') : [],
        seed: typeof seed === 'number' ? seed : null,
    };
}

export function trainClassicalNatively(job: NativeClassicalJob, data: RunDataset): Promise<Record<string, unknown>> {
    return invoke<Record<string, unknown>>('classical_train_records', { headers: data.headers, rows: data.records, config: job });
}
