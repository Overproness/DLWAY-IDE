import { registerJobHandler } from '@/lib/jobs/runner';
import { useJobStore } from '@/lib/jobs/jobStore';
import { analyzeSession } from './extraction/extract';
import { getSession, assertResearchOwner, listRuns, listSpecs, listGenerations, updateSession, notifyResearch } from './repository';
import { getActiveProjectId, getProjectLockState, subscribeProject, subscribeProjectLock } from '@/lib/project-store';
import { openStudioDb } from '@/lib/idb/schema';
import { get } from '@/lib/idb/db';
import { readProviderSettings } from '@/lib/ai/settings';
import type { GenerationTarget } from './types';
import type { JobContext } from '@/lib/jobs/types';
import { getLocalModelName, getLocalModelOrigin, isOfflineAi } from '@/lib/ai/offline';
import { networkReaderKey, readNetworkReader } from './networkReaderSettings';
import type { PageReaderKind } from './ingestion/localReaders';
import type { VisionPageReader } from './ingestion/vision';
let registered = false;
export function registerResearchJobs(): void {
  if (registered) return; registered = true;
  registerJobHandler('extract', researchExtractionJob);
  registerJobHandler('researchStage', researchFigureJob);
  registerJobHandler('ocr', researchOcrJob);
}
export function enqueueFigures(projectId: string, sessionId: string, runId: string) {
  registerResearchJobs();
  return useJobStore.getState().enqueue({ id: 'research-figures-' + runId, projectId, kind: 'researchStage', title: 'Research · generate result figures', input: { module: 'research', sessionId, runId } });
}
export async function researchFigureJob(ctx: JobContext) {
  const { runId } = ctx.job.input as { runId: string };
  assertResearchOwner(ctx.job.projectId); ctx.signal.throwIfAborted();
  const run = (await listRuns(ctx.job.projectId)).find(run => run.id === runId && run.status === 'completed');
  const spec = run && (await listSpecs(ctx.job.projectId)).find(spec => spec.hash === run.specHash);
  if (!run || !spec) throw new Error('Verified run/spec artifacts are unavailable.');
  const { publishRunFigures } = await import('./figures/coordinator');
  ctx.report({ stage: 'Publishing measured figures', unit: 'steps', done: 0, total: spec.figures.length });
  const statuses = await publishRunFigures(spec, run, ctx.signal);
  ctx.report({ stage: 'Result figures saved', done: statuses.length });
  const session = await getSession(run.sessionId);
  if (session.latestSpecId === spec.id) await updateSession(session, { state: 'results_ready', diagnostic: null });
  notifyResearch(run.projectId);
  return { module: 'research', runId, statuses };
}
const scanning = new Set<string>();
export async function recoverFigureJobs(projectId: string): Promise<void> {
  if (scanning.has(projectId) || getActiveProjectId() !== projectId || getProjectLockState() !== 'leader') return;
  scanning.add(projectId);
  try {
    const generations = await listGenerations(projectId), db = await openStudioDb();
    for (const run of await listRuns(projectId)) {
      if (run.status !== 'completed' || !generations.some(generation => generation.id === run.generationId && generation.status === 'committed')) continue;
      const state = await get<{ status: string }>(db, 'kv', 'research:figures:' + projectId + ':' + run.id);
      if (state?.status !== 'completed') enqueueFigures(projectId, run.sessionId, run.id);
    }
  } finally { scanning.delete(projectId); }
}
/** Installed at Studio boot; results do not depend on the Research or Dashboard view mounting. */
export function installResearchRecovery(): () => void {
  const scan = () => { const projectId = getActiveProjectId(); if (projectId) void recoverFigureJobs(projectId).catch(() => { /* A persisted job exposes retry and its diagnostic. */ }); };
  window.addEventListener('studio:researchChanged', scan);
  const project = subscribeProject(scan), lock = subscribeProjectLock(scan); scan();
  return () => { window.removeEventListener('studio:researchChanged', scan); project(); lock(); };
}
export async function researchExtractionJob(ctx: JobContext) {
    const { module, sessionId, target } = ctx.job.input as { module: string; sessionId: string; target: GenerationTarget };
    if (module !== 'research') throw new Error('Unknown extraction job.');
    const session = await getSession(sessionId);
    if (session.projectId !== ctx.job.projectId) throw new Error('Project mismatch.');
    assertResearchOwner(session.projectId);
    const spec = await analyzeSession(sessionId, target, ctx.signal, (stage, done) => { ctx.report({ stage, done, unit: 'steps' }); });
    return { module: 'research', sessionId, specId: spec.id };
}
export function enqueueAnalysis(projectId: string, sessionId: string, target: GenerationTarget) {
  registerResearchJobs();
  const existing = Object.values(useJobStore.getState().jobs).find(j => j.projectId === projectId && ['queued', 'running'].includes(j.state) && (j.input as { sessionId?: string })?.sessionId === sessionId);
  if (existing) return existing;
  return useJobStore.getState().enqueue({ projectId, kind: 'extract', title: 'Research · analyze sources', input: { module: 'research', sessionId, target } });
}
/** What a reading job was asked to read, beyond "the pages that still need OCR". */
export interface OcrRequest {
  /** Read exactly these pages and replace what is on them. */
  pages?: number[];
  dpi?: number;
  /** Turn the page image clockwise before reading it. */
  turn?: 0 | 90 | 180 | 270;
  languages?: string[];
}
export async function researchOcrJob(ctx: JobContext) {
  // Data Hub's OCR runs as the same kind of job
  if ((ctx.job.input as { module?: string }).module === 'datahub') return (await import('@/lib/dataHub/documentOcr')).datasetOcrJob(ctx);
  const { module, sessionId, documentId, pages, dpi, turn, languages, mode, confirmed, reader } = ctx.job.input as { module: string; sessionId: string; documentId: string; mode?: 'local' | 'vision'; confirmed?: boolean; reader?: PageReaderKind } & OcrRequest;
  if (module !== 'research') throw new Error('Unknown OCR job.');
  assertResearchOwner(ctx.job.projectId);
  if (mode === 'vision') {
    // Page images leave this device only for a run a person confirmed, and only while the setting is on. A model on this computer or in the browser gets nothing off the device, so it needs only the confirmation.
    const where = reader ?? 'provider';
    if (!confirmed || (where === 'provider' && !readProviderSettings()?.research.shareImages)) throw new Error('Sending page images to your AI provider is turned off, or this run was not confirmed. Start it again from the source.');
    if (where === 'network' && isOfflineAi()) throw new Error('Offline AI is on, so no page is sent to a server elsewhere. Turn it off, or read with a model on this computer.');
    if (!pages?.length) throw new Error('No pages were chosen to read.');
    const { visionDocument } = await import('./ingestion/vision');
    const local = await localPageReader(where, (text) => ctx.report({ stage: text, done: 0, total: pages.length, unit: 'steps' }));
    const summary = await visionDocument(ctx.job.projectId, documentId, { signal: ctx.signal, sessionId, pages, turn, read: local.read, lanes: local.lanes, report: (stage, done, total) => ctx.report({ stage, done, total, unit: 'steps' }) }).finally(() => local.close?.());
    if (summary.failed.length) ctx.log('warn', 'Pages that could not be read: ' + summary.failed.join(', '));
    return { module: 'research', documentId, ...summary };
  }
  const { ocrDocument } = await import('./ingestion/ocr');
  const summary = await ocrDocument(ctx.job.projectId, documentId, { signal: ctx.signal, pages, dpi, turn, languages, report: (stage, done, total) => ctx.report({ stage, done, total, unit: 'steps' }) });
  if (summary.failed.length) ctx.log('warn', 'Pages that could not be read: ' + summary.failed.join(', '));
  return { module: 'research', documentId, ...summary };
}
/** The reader for a run that stays on this computer; nothing for the provider, which is vision.ts's default. */
async function localPageReader(where: PageReaderKind, onProgress: (text: string) => void): Promise<{ read?: VisionPageReader; lanes?: number; close?: () => void }> {
  if (where === 'provider') return {};
  const { computerReader, browserReader, networkReader } = await import('./ingestion/localReaders');
  if (where === 'network') {
    const server = readNetworkReader();
    if (!server) throw new Error('No server on your network is set up. Add one in Settings → Research, then start again.');
    return { read: networkReader(server.url, server.model, networkReaderKey()), lanes: 1 };
  }
  if (where === 'browser') {
    const read = browserReader({ onProgress });
    return { read, lanes: 1, close: () => read.close() };
  }
  const origin = getLocalModelOrigin();
  const model = getLocalModelName();
  if (!origin || !model) throw new Error('No model on this computer is connected. Connect one in Settings → AI controls, then start again.');
  return { read: computerReader(origin, model), lanes: 1 };
}
/** Reads a source's scanned pages in the background. One job per document, however often it is asked for. */
export function enqueueOcr(projectId: string, sessionId: string, document: { id: string; filename: string }, request: OcrRequest = {}) {
  registerResearchJobs();
  const existing = Object.values(useJobStore.getState().jobs).find(j => j.projectId === projectId && j.kind === 'ocr' && ['queued', 'running'].includes(j.state) && (j.input as { documentId?: string })?.documentId === document.id);
  if (existing) return existing;
  const title = request.pages?.length ? 'Research · OCR ' + (request.pages.length === 1 ? 'page ' + request.pages[0] : request.pages.length + ' pages') + ' of ' + document.filename : 'Research · OCR ' + document.filename;
  return useJobStore.getState().enqueue({ projectId, kind: 'ocr', title, input: { module: 'research', sessionId, documentId: document.id, ...request } });
}
/**
 * Reads pages of a source with the user's own AI provider, in the background. Only for a run the person
 * confirmed (the screens ask first); the job checks again when it starts that page images may be sent.
 */
export function enqueueVisionReading(projectId: string, sessionId: string, document: { id: string; filename: string }, pages: number[], turn: 0 | 90 | 180 | 270 = 0, reader: PageReaderKind = 'provider') {
  registerResearchJobs();
  const existing = Object.values(useJobStore.getState().jobs).find(j => j.projectId === projectId && j.kind === 'ocr' && ['queued', 'running'].includes(j.state) && (j.input as { documentId?: string })?.documentId === document.id);
  if (existing) return existing;
  const title = 'Research · ' + (reader === 'provider' ? 'AI reading' : 'model reading') + ' of ' + (pages.length === 1 ? 'page ' + pages[0] : pages.length + ' pages') + ' of ' + document.filename;
  return useJobStore.getState().enqueue({ projectId, kind: 'ocr', title, input: { module: 'research', sessionId, documentId: document.id, mode: 'vision', pages, turn, confirmed: true, reader } });
}
