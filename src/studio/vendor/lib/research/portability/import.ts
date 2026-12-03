import { strFromU8 } from 'fflate';
import { readResearchArchive } from './archive';
import { importSpec } from './spec';
import { compileProject } from '../generation/compile';
import { documentSchema, generationSchema, paperPageSchema, runSchema, specSchema } from '../schemas';
import { saveDocument, saveRun, saveSpec } from '../repository';
import { newId, sha256 } from '../hash';
import { storePages } from '../storage';
import { putBlob } from '@/lib/dataHub/storage/opfs';
import type { PaperDocument, ResearchRun, ResearchSpec } from '../types';
import { validateDashboardArchive, importDashboard } from './dashboard';
import { savePaperFacts } from '../paper/store';
import { paperFactsSchema } from '../schemas';

export async function importResearchArchive(projectId: string, bytes: Uint8Array) {
  const files = await readResearchArchive(bytes);
  const original = specSchema.parse(JSON.parse(strFromU8(files['research/spec.json'])));
  const portable = JSON.parse(strFromU8(files['research/portable.json']));
  if (portable.schemaVersion !== 1) throw new Error('Unsupported Research archive version.');
  const previous = generationSchema.parse({ ...portable.generation, files: portable.generation.baseline });
  const documents: PaperDocument[] = portable.documents.map((doc: unknown) => documentSchema.parse(doc));
  const revisions = Object.entries(files).filter(([path]) => /^research\/spec-revisions\/[a-f0-9]{64}\.json$/.test(path)).map(([, bytes]) => specSchema.parse(JSON.parse(strFromU8(bytes))));
  const originalSpecs = new Map([original, ...revisions].map(spec => [spec.hash, spec]));
  await validateDashboardArchive(files);
  const originalRuns: ResearchRun[] = Object.entries(files).filter(([path]) => /^runs\/[^/]+\/run.json$/.test(path)).map(([, value]) => runSchema.parse(JSON.parse(strFromU8(value))));
  // Complete validation before any local state is mutated.
  for (const source of [...originalSpecs.values()].flatMap(spec => spec.sources)) {
    const document = documents.find(d => d.id === source.documentId && d.hash === source.hash);
    if (!document) throw new Error('Source inventory disagrees with the specification.');
    const pdf = files['research/pdfs/' + document.id + '.pdf'];
    if (pdf && await sha256(pdf) !== document.hash) throw new Error('Source content hash mismatch.');
    const pages = files['research/pages/' + document.id + '.json'];
    if (pages) JSON.parse(strFromU8(pages)).forEach((page: unknown) => paperPageSchema.parse(page));
  }
  for (const run of originalRuns) {
    if (!originalSpecs.has(run.specHash) || run.sessionId !== original.sessionId) throw new Error('Run provenance refers to an unavailable specification revision.');
    for (const artifact of run.artifacts) if (files[artifact.path] && (files[artifact.path].byteLength !== artifact.size || await sha256(files[artifact.path]) !== artifact.hash)) throw new Error('Artifact content hash mismatch.');
  }
  const imported = await importSpec(projectId, original);
  const documentIds = new Map(original.sources.map((source, index) => [source.documentId, imported.spec.sources[index].documentId]));
  for (const document of documents) if (!documentIds.has(document.id)) documentIds.set(document.id, newId('paper'));
  const remapSources = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(remapSources);
    if (entry && typeof entry === 'object') return Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, ['documentId', 'sourceDocumentId'].includes(key) && typeof value === 'string' ? documentIds.get(value) ?? value : remapSources(value)]));
    return entry;
  };
  const specs = new Map<string, ResearchSpec>([[original.hash, imported.spec]]);
  for (const revision of originalSpecs.values()) if (revision.hash !== original.hash) specs.set(revision.hash, await saveSpec({ ...remapSources(revision) as ResearchSpec, id: newId('spec'), projectId, sessionId: imported.session.id, hash: '', createdAt: Date.now() }));
  for (const source of [...new Map([...originalSpecs.values()].flatMap(spec => spec.sources).map(source => [source.documentId, source])).values()]) {
    const originalDocument = documents.find(d => d.id === source.documentId)!;
    const id = documentIds.get(source.documentId)!;
    const pdf = files['research/pdfs/' + source.documentId + '.pdf'], text = files['research/pages/' + source.documentId + '.json'];
    const parsedHash = text ? await storePages(projectId, id, JSON.parse(strFromU8(text))) : null;
    const blobHash = pdf ? (await putBlob(projectId, new Blob([new Uint8Array(pdf).buffer], { type: 'application/pdf' }))).hash : null;
    await saveDocument({ ...originalDocument, id, projectId, parsedHash, blobHash, diagnostics: [...originalDocument.diagnostics, ...(!pdf ? ['Source PDF bytes were not included in this archive.'] : []), ...(!text ? ['Source page text was not included.'] : [])] });
  }
  if (files['research/paper.json']) {
    // The paper's numbers and the person's answers, with their evidence pointing at the documents as they are named here.
    const facts = paperFactsSchema.safeParse(remapSources(JSON.parse(strFromU8(files['research/paper.json']))));
    if (facts.success) await savePaperFacts(projectId, imported.session.id, facts.data);
  }
  const generation = await compileProject(imported.spec, imported.spec.experiments[0].id, previous.target);
  const canonicalFiles = { ...generation.files };
  for (const [path, value] of Object.entries(files)) if (!path.startsWith('runs/') && !path.startsWith('research/pages/') && !path.startsWith('research/pdfs/') && !path.startsWith('research/chart-data/') && !path.startsWith('research/spec-revisions/') && !['research/portable.json', 'research/checksums.json', 'research/dashboard.json', '.dlway/visualizations/dashboard.json', 'research/paper.json'].includes(path)) {
    if (['research/spec.json', 'research/sources.json', '.dlway/project.json', '.dlway/research/generation.json', '.dlway/model/graph.json'].includes(path)) continue;
    let text = new TextDecoder('utf-8', { fatal: true }).decode(value);
    if (path.startsWith('configs/') && path.endsWith('.json')) {
      const remap = (entry: unknown): unknown => {
        if (Array.isArray(entry)) return entry.map(remap);
        if (entry && typeof entry === 'object') return Object.fromEntries(Object.entries(entry).map(([key, v]) => [key, key === 'documentId' && typeof v === 'string' ? documentIds.get(v) ?? v : key === 'specHash' && typeof v === 'string' && specs.has(v) ? specs.get(v)!.hash : remap(v)]));
        return entry;
      };
      text = JSON.stringify(remap(JSON.parse(text)), null, 2) + '\n';
    }
    generation.files[path] = text;
  }
  generation.baseline = canonicalFiles;
  generation.hashes = Object.fromEntries(await Promise.all(Object.entries(generation.files).map(async ([path, value]) => [path, await sha256(value)])));
  const runs: ResearchRun[] = [];
  const runIds = new Map<string, string>();
  for (const run of originalRuns) {
    const id = newId('run'), artifacts: ResearchRun['artifacts'] = [];
    runIds.set(run.id, id);
    for (const artifact of run.artifacts) {
      const content = files[artifact.path];
      const blobHash = content ? (await putBlob(projectId, new Blob([new Uint8Array(content).buffer]))).hash : null;
      artifacts.push({ ...artifact, path: artifact.path.replace('runs/' + run.id + '/', 'runs/' + id + '/'), blobHash, location: content ? 'browser' : 'export' });
    }
    const accepted = { ...run, id, projectId, sessionId: imported.session.id, generationId: generation.id, specHash: specs.get(run.specHash)!.hash, artifacts, environment: { ...run.environment, originalSpecHash: run.specHash, originalGenerationId: run.generationId, originalRunId: run.id, imported: 'true' } };
    await saveRun(accepted); runs.push(accepted);
  }
  await importDashboard(projectId, files, runIds, new Map([...specs].map(([hash, spec]) => [hash, spec.hash])), imported.session.id);
  return { ...imported, generation, runs };
}
