import { sha256, newId } from '../hash';
import { saveDocument, updateSession, listDocuments } from '../repository';
import { RESEARCH_LIMITS } from '../limits';
import { storePages } from '../storage';
import type { ResearchSession, PaperDocument, PaperPage } from '../types';
export async function addManualText(session: ResearchSession, title: string, text: string) {
  if (!text.trim() || text.length > 100000) throw new Error('Supply between 1 and 100,000 characters of page text.');
  if (session.assignments.length >= 10) throw new Error('Session already contains ten sources.');
  const existing = (await listDocuments(session.projectId)).filter(doc => session.assignments.some(a => a.documentId === doc.id));
  if (existing.reduce((n, doc) => n + doc.size, 0) + new TextEncoder().encode(text).length > RESEARCH_LIMITS.sourceBytes || existing.reduce((n, doc) => n + doc.pageCount, 0) + 1 > RESEARCH_LIMITS.sessionPages) throw new Error('Session source limits exceeded.');
  const id = newId('manual'), hash = await sha256(text);
  const blocks = text.split(/\n\s*\n/).filter(Boolean).map((text, index) => ({ id: 'manual-block-' + index, text, bbox: [0, index * 20, 600, 20] as [number, number, number, number] }));
  const page: PaperPage = { page: 1, width: 600, height: Math.max(800, blocks.length * 20), rotation: 0, blocks, needsOcr: false, warnings: ['Manually supplied text; original page geometry unavailable.'] };
  const parsedHash = await storePages(session.projectId, id, [page]);
  const document: PaperDocument = { schemaVersion: 1, id, projectId: session.projectId, hash, blobHash: null, parsedHash, filename: (title.trim() || 'Manual source') + '.txt', source: 'manual', sourceInput: 'Manually supplied page text', arxivId: null, title: title.trim() || 'Manual source text', authors: [], size: new TextEncoder().encode(text).length, pageCount: 1, parserVersion: 'manual-1', status: 'ready', diagnostics: ['Evidence refers to supplied text rather than recovered PDF layout.'], createdAt: Date.now() };
  await saveDocument(document);
  return updateSession(session, { assignments: [...session.assignments, { documentId: id, role: 'reference', included: true, parentId: null }], latestSpecId: null, state: 'draft' });
}
