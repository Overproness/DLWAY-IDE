import { specSchema } from '../schemas';
import { newId } from '../hash';
import { createSession, saveSpec, updateSession, saveDocument } from '../repository';
import type { ResearchSession, ResearchSpec } from '../types';

/** An imported spec retains source hashes but advertises missing source bytes explicitly. */
export async function importSpec(projectId: string, input: unknown): Promise<{ session: ResearchSession; spec: ResearchSpec }> {
  const original = specSchema.parse(input), session = await createSession(projectId, original.title);
  const mapping = new Map(original.sources.map(source => [source.documentId, newId('paper')]));
  const remap = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(remap);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, (key === 'documentId' || key === 'sourceDocumentId') && typeof entry === 'string' ? mapping.get(entry) ?? entry : remap(entry)]));
    return value;
  };
  const draft = specSchema.parse({ ...remap(original) as ResearchSpec, id: newId('spec'), projectId, sessionId: session.id, revision: 1, hash: '', createdAt: Date.now() });
  for (const source of draft.sources) await saveDocument({ schemaVersion: 1, id: source.documentId, projectId, hash: source.hash, blobHash: null, parsedHash: null, filename: source.title + '.pdf', source: 'manual', sourceInput: 'Imported specification; source bytes unavailable', arxivId: source.arxivId, title: source.title, authors: [], size: 0, pageCount: 0, parserVersion: '1', status: 'ready', diagnostics: ['Source bytes and page text were not included. Reattach this paper to verify evidence.'], createdAt: Date.now() });
  const spec = await saveSpec(draft);
  const updated = await updateSession(session, { latestSpecId: spec.id, selectedExperimentId: spec.experiments[0].id, state: 'review_required', assignments: draft.sources.map(source => ({ documentId: source.documentId, role: source.role, included: true, parentId: null })) });
  return { session: updated, spec };
}
