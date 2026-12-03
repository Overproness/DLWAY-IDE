import { zipSync, Unzip, UnzipInflate, strToU8, strFromU8 } from 'fflate';
import { RESEARCH_LIMITS } from '../limits';
import { validateFilePaths, safeProjectPath } from '../generation/compile';
import { currentProjectFiles } from '../generation/publish';
import { sha256 } from '../hash';
import { listDocuments, listRuns, listSpecs } from '../repository';
import { loadPages } from '../storage';
import { getBlobByHash } from '@/lib/dataHub/storage/opfs';
import type { GenerationManifest, ResearchSpec } from '../types';
import { exportDashboard } from './dashboard';
import { loadPaperFacts } from '../paper/store';
import { paperMarkdown, sameExperimentRevisions } from '../paper/compare';
import { integrityMarkdown } from '../execution/integrity';
import { loadProject } from '@/lib/project-store';

/** Inspect declared ZIP sizes before decompression; ZIP64/encryption and duplicate paths rejected. */
function zipDirectory(bytes: Uint8Array): Map<string, number> {
  if (bytes.length > RESEARCH_LIMITS.archiveBytes) throw new Error('Archive exceeds 100 MiB.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('Invalid ZIP directory.');
  const count = view.getUint16(end + 10, true), start = view.getUint32(end + 16, true), size = view.getUint32(end + 12, true);
  if (count > RESEARCH_LIMITS.archiveEntries || count === 65535 || start + size > end || view.getUint16(end + 4, true) || view.getUint16(end + 6, true) || view.getUint16(end + 8, true) !== count || end + 22 + view.getUint16(end + 20, true) !== bytes.length) throw new Error('Unsupported or oversized ZIP directory.');
  const paths = new Map<string, number>(), keys = new Set<string>(); let offset = start, total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new Error('Invalid ZIP entry.');
    const flags = view.getUint16(offset + 8, true), method = view.getUint16(offset + 10, true), expanded = view.getUint32(offset + 24, true), nameLength = view.getUint16(offset + 28, true);
    const compressed = view.getUint32(offset + 20, true), local = view.getUint32(offset + 42, true), fileMode = view.getUint32(offset + 38, true) >>> 16;
    if (flags & 1 || ![0, 8].includes(method) || expanded === 0xffffffff || compressed === 0xffffffff || local + 30 > start || view.getUint32(local, true) !== 0x04034b50 || (fileMode & 0xf000) === 0xa000) throw new Error('Unsupported ZIP encoding or link.');
    const next = offset + 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    if (next > end) throw new Error('Truncated ZIP entry.');
    const path = strFromU8(bytes.subarray(offset + 46, offset + 46 + nameLength));
    if (!safeProjectPath(path) || keys.has(path.toLowerCase())) throw new Error('Unsafe or duplicate archive path.');
    const localNameLength = view.getUint16(local + 26, true), localExtraLength = view.getUint16(local + 28, true);
    if (local + 30 + localNameLength + localExtraLength + compressed > start || strFromU8(bytes.subarray(local + 30, local + 30 + localNameLength)) !== path || view.getUint16(local + 8, true) !== method) throw new Error('ZIP local/central entries disagree.');
    if ([...keys].some(key => key.startsWith(path.toLowerCase() + '/') || path.toLowerCase().startsWith(key + '/'))) throw new Error('Archive file/directory paths collide.');
    keys.add(path.toLowerCase()); paths.set(path, expanded); total += expanded;
    if (total > RESEARCH_LIMITS.archiveBytes || expanded > RESEARCH_LIMITS.archiveBytes) throw new Error('Archive expands beyond 100 MiB.');
    offset = next;
  }
  if (offset !== start + size) throw new Error('ZIP directory size mismatch.');
  return paths;
}
export function inspectZip(bytes: Uint8Array): string[] { return [...zipDirectory(bytes).keys()]; }
export async function readResearchArchive(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  const declared = zipDirectory(bytes), paths = [...declared.keys()], files: Record<string, Uint8Array> = Object.create(null);
  let total = 0;
  const archive = new Unzip(file => {
    const expected = declared.get(file.name);
    if (expected === undefined || files[file.name]) throw new Error('Unexpected or repeated ZIP entry.');
    const chunks: Uint8Array[] = []; let size = 0;
    file.ondata = (error, data, final) => {
      if (error) throw error;
      size += data.byteLength; total += data.byteLength;
      if (size > expected || total > RESEARCH_LIMITS.archiveBytes) { file.terminate(); throw new Error('Archive expands beyond its declared size or 100 MiB.'); }
      chunks.push(data);
      if (final) {
        if (size !== expected) throw new Error('ZIP entry size mismatch.');
        const content = new Uint8Array(size); let position = 0;
        for (const chunk of chunks) { content.set(chunk, position); position += chunk.length; }
        files[file.name] = content;
      }
    };
    file.start();
  });
  archive.register(UnzipInflate);
  // Small compressed pushes bound peak decompressor allocation even for false size headers.
  for (let offset = 0; offset < bytes.length; offset += 2048) archive.push(bytes.subarray(offset, offset + 2048), offset + 2048 >= bytes.length);
  if (Object.keys(files).length !== paths.length) throw new Error('ZIP entries disagree.');
  const checksumBytes = files['research/checksums.json']; if (!checksumBytes) throw new Error('Research checksums are missing.');
  const checksums = JSON.parse(strFromU8(checksumBytes)) as Record<string, string>;
  if (Object.keys(checksums).length !== paths.length - 1) throw new Error('Incomplete checksum inventory.');
  for (const path of paths) if (path !== 'research/checksums.json' && (!checksums[path] || await sha256(files[path]) !== checksums[path])) throw new Error('Checksum mismatch: ' + path);
  return files;
}
export async function exportResearchArchive(spec: ResearchSpec, generation: GenerationManifest, includeSources = false): Promise<Uint8Array> {
  const textFiles = currentProjectFiles(spec.projectId);
  const files: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(textFiles)) if (safeProjectPath(path) && !path.startsWith('node_modules/') && !path.startsWith('.venv/')) files[path] = strToU8(content);
  files['research/spec.json'] = strToU8(JSON.stringify(spec, null, 2));
  validateFilePaths(Object.fromEntries(Object.keys(files).map(path => [path, ''])));
  const revisions = (await listSpecs(spec.projectId)).filter(revision => revision.sessionId === spec.sessionId);
  const allSources = [...spec.sources, ...revisions.flatMap(revision => revision.sources)];
  const documents = (await listDocuments(spec.projectId)).filter(d => allSources.some(s => s.documentId === d.id));
  for (const document of documents) {
    try { files['research/pages/' + document.id + '.json'] = strToU8(JSON.stringify(await loadPages(document))); } catch { /* Export the explicit unavailable evidence state. */ }
    if (includeSources && document.blobHash) { const blob = await getBlobByHash(spec.projectId, document.blobHash); if (!blob) throw new Error('Requested source bytes are unavailable: ' + document.filename); files['research/pdfs/' + document.id + '.pdf'] = new Uint8Array(await blob.arrayBuffer()); }
  }
  const runs = (await listRuns(spec.projectId)).filter(run => run.sessionId === spec.sessionId);
  for (const revision of revisions) files['research/spec-revisions/' + revision.hash + '.json'] = strToU8(JSON.stringify(revision));
  for (const run of runs) {
    files['runs/' + run.id + '/run.json'] = strToU8(JSON.stringify(run));
    for (const artifact of run.artifacts) if (artifact.blobHash) { const blob = await getBlobByHash(spec.projectId, artifact.blobHash); if (blob) { if (blob.size > RESEARCH_LIMITS.artifactBytes) throw new Error('Artifact exceeds export limit.'); const bytes = new Uint8Array(await blob.arrayBuffer()); if (await sha256(bytes) !== artifact.hash) throw new Error('Artifact checksum mismatch.'); files[artifact.path] = bytes; } }
  }
  files['research/portable.json'] = strToU8(JSON.stringify({ schemaVersion: 1, documents: documents.map(d => ({ ...d, blobHash: includeSources ? d.blobHash : null })), generation: { ...generation, files: {}, baseline: generation.baseline }, sourceBytesIncluded: includeSources, credentialsIncluded: false }));
  await exportDashboard(spec.projectId, files);
  // The paper's numbers, and how they compare with the runs, go with the record.
  const paper = await loadPaperFacts(spec.projectId, spec.sessionId);
  if (paper.reported.length || paper.protocols.length || paper.baselines?.length) {
    files['research/paper.json'] = strToU8(JSON.stringify(paper));
    const table = paperMarkdown(spec, paper, runs, generation, await sameExperimentRevisions(spec, await listSpecs(spec.projectId)));
    if (table && files['REPRODUCTION.md']) files['REPRODUCTION.md'] = strToU8(strFromU8(files['REPRODUCTION.md']) + '\n' + table);
  }
  const integrity = integrityMarkdown(runs);
  if (integrity && files['REPRODUCTION.md']) files['REPRODUCTION.md'] = strToU8(strFromU8(files['REPRODUCTION.md']) + '\n' + integrity);
  const project = loadProject(spec.projectId); if (project) files['.dlway/project.json'] = strToU8(JSON.stringify(project, null, 2));
  files['research/checksums.json'] = strToU8(JSON.stringify(Object.fromEntries(await Promise.all(Object.entries(files).map(async ([path, value]) => [path, await sha256(value)])))));
  if (Object.keys(files).length > RESEARCH_LIMITS.archiveEntries || Object.values(files).reduce((sum, value) => sum + value.byteLength, 0) > RESEARCH_LIMITS.archiveBytes) throw new Error('Export exceeds Research archive limits.');
  const bytes = zipSync(files, { level: 6 });
  if (bytes.length > RESEARCH_LIMITS.archiveBytes) throw new Error('Compressed archive exceeds 100 MiB.');
  return bytes;
}
