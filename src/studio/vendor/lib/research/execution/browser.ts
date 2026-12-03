import { fingerprint, newId, sha256 } from '../hash';
import { runSchema } from '../schemas';
import { APP_VERSION } from '@/lib/repro/capsule/environment';
import { assertResearchOwner, saveRun, saveGeneration } from '../repository';
import { currentProjectFiles } from '../generation/publish';
import { validateConfig } from '../config/resolve';
import { putBlob } from '@/lib/dataHub/storage/opfs';
import { RESEARCH_LIMITS } from '../limits';
import type { GenerationManifest, ResearchSpec, ResearchRun } from '../types';
import type { trainEvaluate } from './browserRuntime.mjs';
import { researchIntegrity } from './integrity';

/** Runs the generation as it was frozen with a given configuration: to repeat a run (a verification), or several seeds of one (a group). */
export interface FrozenRun { config: ResearchRun['config']; verifyOf?: string; group?: string }

export async function runBrowser(generation: GenerationManifest, spec: ResearchSpec, mode: 'smoke' | 'full', signal: AbortSignal, report: (observation: ResearchRun['history'][number]) => void, rows?: Record<string, unknown>[], recordRun?: (id: string) => Promise<void>, frozen?: FrozenRun): Promise<ResearchRun> {
  assertResearchOwner(generation.projectId);
  if (generation.target !== 'tfjs' || generation.status !== 'committed') throw new Error('Publish a browser project before running.');
  // A frozen run (a verification, or one of several seeds) reads the generation as it was frozen with the configuration given: never the files as they are now.
  const files = frozen ? generation.files : currentProjectFiles(generation.projectId);
  if (!frozen) for (const path of ['src/runtime.mjs', 'train.mjs']) if (files[path] !== generation.files[path]) throw new Error('Code changed after generation. Regenerate or run the edited project outside the browser.');
  const configPath = `configs/${mode === 'smoke' ? 'smoke' : 'effective'}.json`;
  const written = JSON.parse(files[configPath] ?? generation.files[configPath]);
  const doc = frozen ? { ...written, values: frozen.config } : written;
  const experiment = spec.experiments.find(e => e.id === doc.experimentId);
  if (!experiment || doc.specHash !== spec.hash) throw new Error('Config references a different specification.');
  const errors = validateConfig(experiment, 'tfjs', doc.values);
  if (Object.keys(errors).length) throw new Error(JSON.stringify(errors));
  if (mode === 'full' && !rows && typeof doc.values.dataPath === 'string' && files[doc.values.dataPath]) rows = JSON.parse(files[doc.values.dataPath]);
  if (mode === 'full' && (!rows?.length || JSON.stringify(rows).length > RESEARCH_LIMITS.artifactBytes)) throw new Error('Bind a full JSON dataset within the browser transfer limit.');
  const run: ResearchRun = runSchema.parse({ schemaVersion: 1, id: newId('run'), projectId: generation.projectId, sessionId: generation.sessionId, generationId: generation.id, experimentId: experiment.id, specHash: spec.hash, configHash: await fingerprint(doc.values), codeHash: await fingerprint(Object.fromEntries(Object.entries(files).filter(([p]) => p.endsWith('.mjs')))), dataHash: await fingerprint(mode === 'smoke' ? { source: 'synthetic-v1', seed: doc.values.seed, shape: doc.architecture.inputShape } : rows), config: doc.values, mode, runtime: 'TensorFlow.js 4.22 CPU worker', environment: { target: 'browser', backend: 'cpu', dlway: APP_VERSION.version, ...(frozen?.verifyOf ? { verifyOf: frozen.verifyOf } : {}), ...(frozen?.group ? { group: frozen.group } : {}) }, status: 'running', history: [], metrics: [], classes: [], confusion: [], predictions: [], artifacts: [], checks: [], diagnostic: null, startedAt: Date.now(), finishedAt: null });
  await saveRun(run);
  await recordRun?.(run.id);
  // The data a full run reads is checked beside it (integrity.ts); the run goes on whatever it finds.
  const integrity = mode === 'full' && rows ? await researchIntegrity(rows, doc.values) : null;
  const worker = new Worker(new URL('../workers/run.worker.ts', import.meta.url), { type: 'module' });
  let tfjs: string | null = null, backend = 'cpu';
  try {
    const result = await new Promise<Awaited<ReturnType<typeof trainEvaluate>>>((resolve, reject) => {
      const abort = () => { worker.terminate(); reject(new DOMException('Run cancelled', 'AbortError')); };
      signal.addEventListener('abort', abort, { once: true });
      worker.onerror = () => { signal.removeEventListener('abort', abort); reject(new Error('Training worker failed.')); };
      worker.onmessage = event => { const msg = event.data; if (msg.type === 'observation') { run.history.push(msg.row); report(msg.row); } else { signal.removeEventListener('abort', abort); if (msg.type === 'done') { tfjs = typeof msg.tfjs === 'string' ? msg.tfjs : null; backend = typeof msg.backend === 'string' ? msg.backend : 'cpu'; resolve(msg.result); } else reject(new Error(msg.message)); } };
      signal.throwIfAborted(); worker.postMessage({ type: 'run', document: doc, rows });
    });
    assertResearchOwner(run.projectId);
    const artifacts: ResearchRun['artifacts'] = [];
    for (const [path, content, kind] of [['weights.bin', new Blob([result.checkpoint.weightData]), 'checkpoint'], ['model.json', new Blob([JSON.stringify({ modelTopology: result.checkpoint.modelTopology, weightSpecs: result.checkpoint.weightSpecs })], { type: 'application/json' }), 'model'], ['preprocessing.json', new Blob([JSON.stringify(result.preprocessing)]), 'preprocessing']] as const) {
      if (content.size > RESEARCH_LIMITS.artifactBytes) throw new Error('Artifact exceeds the browser limit.');
      const reference = await putBlob(run.projectId, content);
      artifacts.push({ path: `runs/${run.id}/${path}`, hash: await sha256(new Uint8Array(await content.arrayBuffer())), size: content.size, kind, location: 'browser', blobHash: reference.hash });
    }
    const wanted = doc.mode !== 'smoke' && doc.values.device === 'gpu';
    const completed = runSchema.parse({ ...run, runtime: `TensorFlow.js 4.22 ${backend === 'cpu' ? 'CPU' : 'WebGL'} worker`, environment: { ...run.environment, backend, ...(wanted && backend === 'cpu' ? { note: 'The graphics card was asked for and is not available here: trained on the CPU.' } : {}), ...(tfjs ? { tfjs } : {}) }, history: result.history, metrics: result.metrics, classes: result.classes, confusion: result.confusion, predictions: result.predictions, checks: result.checks, dataHash: await fingerprint(result.dataIdentity), artifacts, status: 'completed', finishedAt: Date.now(), ...(integrity ? { integrity } : {}) });
    await saveRun(completed);
    if (mode === 'smoke' && !frozen?.verifyOf) await saveGeneration({ ...generation, validation: 'smoke_passed' });
    return completed;
  } catch (error) {
    assertResearchOwner(run.projectId);
    await saveRun({ ...run, status: signal.aborted ? 'cancelled' : 'failed', diagnostic: error instanceof Error ? error.message : 'Training failed', finishedAt: Date.now() });
    throw error;
  } finally { worker.terminate(); }
}
