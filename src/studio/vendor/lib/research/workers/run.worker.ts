import { prepareData, trainEvaluate } from '../execution/browserRuntime.mjs';
import { BASELINE_LABEL, baselinePlan, runBaseline } from '../baselines/models';
import type { ResearchRun } from '../types';
let cancelled = false;
self.onmessage = async (event: MessageEvent<{ type: string; document: unknown; rows?: Record<string, unknown>[] }>) => {
  if (event.data.type === 'cancel') { cancelled = true; return; }
  try {
    const tf = await import('@tensorflow/tfjs');
    // The graphics card only where a full run asks for it (M9, D6); smoke checks stay on the CPU, where they repeat exactly. What was used is recorded with the run.
    const run = event.data.document as { mode?: string; values?: { device?: unknown } };
    // Baselines (M9, §4.7) read the same prepared data and split as a run; the graphics card where the configuration asks for it.
    let backend = 'cpu';
    if (run.mode === 'full' && run.values?.device === 'gpu') {
      try { if (await tf.setBackend('webgl')) { await tf.ready(); backend = 'webgl'; } } catch { /* no usable graphics context: the CPU, recorded */ }
    }
    if (backend === 'cpu') { await tf.setBackend('cpu'); await tf.ready(); }
    if (event.data.type === 'baselines') { await baselines(tf, event.data.document as BaselineDocument, event.data.rows); self.postMessage({ type: 'done' }); return; }
    const result = await trainEvaluate(tf, event.data.document, event.data.rows, (row: ResearchRun['history'][number]) => self.postMessage({ type: 'observation', row }), () => cancelled);
    self.postMessage({ type: 'done', result, tfjs: tf.version.tfjs, backend }, [result.checkpoint.weightData]);
  } catch (error) { self.postMessage({ type: 'error', message: error instanceof Error ? error.message : 'Training failed.' }); }
};

interface BaselineDocument { task: string; architecture: { inputShape: number[] }; values: { seed: number; evaluationSplit: 'test' | 'validation' } }

async function baselines(tf: typeof import('@tensorflow/tfjs'), doc: BaselineDocument, rows?: Record<string, unknown>[]) {
  const data = prepareData({ ...doc, mode: 'full' }, rows);
  const plan = baselinePlan(doc.task);
  for (const model of plan) {
    if (cancelled) throw new Error('CANCELLED');
    self.postMessage({ type: 'baseline-started', label: BASELINE_LABEL[model], total: plan.length });
    const result = await runBaseline(tf, model, { ...data, shape: doc.architecture.inputShape }, doc.values.evaluationSplit, doc.values.seed, () => cancelled);
    self.postMessage({ type: 'baseline', result });
  }
}
