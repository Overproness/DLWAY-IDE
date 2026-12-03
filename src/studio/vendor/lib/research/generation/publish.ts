import { getDiskHandle, type PermissionedDirectoryHandle } from "@/lib/idb/diskHandles";
import { commitProjectBatch, loadProject, loadSavedProjects, type SavedSession, type ProjectAssetDraft, flushPendingProjectWrites } from "@/lib/project-store";
import type { FileItem } from "@/components/studio/explorer/files";
import { getWorkspace } from "@/lib/workspace-store";
import { assertResearchOwner, saveGeneration, notifyResearch, getSession, updateSession } from "../repository";
import { validateFilePaths } from "./compile";
import { mergeGeneratedFiles } from "./regenerate";
import type { GenerationManifest, ResearchSpec } from "../types";

export function fileTree(files: Record<string, string>): FileItem[] {
  const root: FileItem[] = [];
  for (const path of Object.keys(files).sort()) { const parts = path.split("/"); let list = root, prefix = ""; for (let index = 0; index < parts.length; index++) { prefix += (index ? "/" : "") + parts[index]; let item = list.find(item => item.name === prefix); if (!item) { item = index === parts.length - 1 ? { name: prefix, type: "file", language: path.endsWith(".py") ? "python" : path.endsWith(".json") ? "json" : path.endsWith(".mjs") ? "javascript" : "plaintext" } : { name: prefix, type: "folder", children: [] }; list.push(item); } if (item.children) list = item.children; } }
  return root;
}
export function currentProjectFiles(projectId: string): Record<string, string> {
  const workspace = getWorkspace(); if (workspace.projectId === projectId && workspace.projectOpened) return { ...workspace.files };
  return { ...(loadSavedProjects().find(session => session.id === projectId)?.fileContents ?? {}) };
}
export async function writeDirectory(root: FileSystemDirectoryHandle, path: string, content: string): Promise<void> {
  const parts = path.split("/"); let dir = root; for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
  const handle = await dir.getFileHandle(parts[parts.length - 1], { create: true }); const writer = await handle.createWritable(); await writer.write(content); await writer.close();
  if (await (await handle.getFile()).text() !== content) throw new Error(`Save verification failed: ${path}`);
}
async function readDiskFile(root: FileSystemDirectoryHandle, path: string): Promise<File | null> {
  try {
    const parts = path.split('/'); let directory = root;
    for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part);
    return await (await directory.getFileHandle(parts.at(-1)!)).getFile();
  } catch (error) { if (error instanceof DOMException && error.name === 'NotFoundError') return null; throw error; }
}
async function removeDiskFile(root: FileSystemDirectoryHandle, path: string): Promise<void> {
  const parts = path.split('/'); let directory = root;
  try {
    for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part);
    await directory.removeEntry(parts.at(-1)!);
  } catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
}
async function writeDiskBlob(root: FileSystemDirectoryHandle, path: string, content: Blob): Promise<void> {
  const parts = path.split('/'); let directory = root;
  for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part, { create: true });
  const writer = await (await directory.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
  await writer.write(content); await writer.close();
}
/** Recovery never decides to overwrite the editor. A pre-commit journal restores original disk bytes. */
export async function recoverPublication(generation: GenerationManifest): Promise<void> {
  assertResearchOwner(generation.projectId);
  if (!/^[-\w]+$/.test(generation.id)) throw new Error('Unsafe publication identity.');
  const root = await getDiskHandle(generation.projectId) as PermissionedDirectoryHandle | null;
  if (!root) { if (generation.status !== 'committed') await saveGeneration({ ...generation, status: 'rollback_required', diagnostic: 'No folder writes need recovery. Review and regenerate the files.' }); return; }
  const journalFile = await readDiskFile(root, '.dlway/research/publication.json');
  if (!journalFile) return;
  const journal = JSON.parse(await journalFile.text());
  if (journal.generationId !== generation.id) throw new Error('Another generation owns the folder journal.');
  if (journal.status === 'rolled_back' || journal.status === 'committed') return;
  if (generation.status !== 'committed') {
    const paths: string[] = journal.paths;
    validateFilePaths(Object.fromEntries(paths.map(path => [path, ''])));
    for (const [index, path] of paths.entries()) {
      assertResearchOwner(generation.projectId);
      if (journal.existed[index]) {
        const backup = await readDiskFile(root, '.dlway/research/backups/' + generation.id + '/' + index);
        if (!backup) throw new Error('Recovery backup is missing for ' + path);
        await writeDiskBlob(root, path, backup);
      } else await removeDiskFile(root, path);
    }
    await saveGeneration({ ...generation, status: 'rollback_required', diagnostic: 'Original folder files restored. Review and regenerate to publish again.' });
  }
  await writeDirectory(root, '.dlway/research/publication.json', JSON.stringify({ generationId: generation.id, status: generation.status === 'committed' ? 'committed' : 'rolled_back' }));
}
export async function publishGeneration(generation: GenerationManifest, spec: ResearchSpec, previous?: GenerationManifest, decisions: Record<string, "keep" | "replace"> = {}): Promise<GenerationManifest> {
  assertResearchOwner(generation.projectId); validateFilePaths(generation.files); await flushPendingProjectWrites();
  const project = loadProject(generation.projectId); if (!project) throw new Error("Destination project is missing.");
  const expected = project.updatedAt, current = currentProjectFiles(project.id);
  const merged = mergeGeneratedFiles(previous?.baseline ?? {}, current, generation.files, decisions);
  if (merged.conflicts.length) throw new Error(`FILE_CONFLICT: inspect edited files and choose Keep or Replace: ${merged.conflicts.map(c => c.path).join(", ")}`);
  const staged = { ...generation, status: "commit_pending" as const }; await saveGeneration(staged);
  let root: PermissionedDirectoryHandle | null = null, durable: GenerationManifest | null = null, journalCreated = false;
  try {
    root = await getDiskHandle(project.id) as PermissionedDirectoryHandle | null;
    if (root) {
      if (root.queryPermission && await root.queryPermission({ mode: "readwrite" }) !== "granted") throw new Error("Disk permission is unavailable; reconnect the project folder before saving.");
      const paths = [...new Set([...Object.keys(generation.files).filter(path => decisions[path] !== 'keep'), ...merged.deletions])];
      const existed: boolean[] = [];
      for (const [index, path] of paths.entries()) {
        const old = await readDiskFile(root, path); existed.push(!!old);
        if (old && path !== '.dlway/project.json' && decisions[path] !== 'replace' && await old.text() !== current[path]) throw new Error('FILE_CONFLICT: folder file changed outside the editor: ' + path + '. Reopen the folder and review the changed file before publishing.');
        if (old) await writeDiskBlob(root, '.dlway/research/backups/' + generation.id + '/' + index, old);
      }
      await writeDirectory(root, ".dlway/research/publication.json", JSON.stringify({ generationId: generation.id, status: "commit_pending", hashes: generation.hashes, paths, existed }));
      journalCreated = true;
      for (const [path, content] of Object.entries(generation.files)) { assertResearchOwner(project.id); if (decisions[path] !== "keep") await writeDirectory(root, path, content); }
      for (const path of merged.deletions) await removeDiskFile(root, path);
    }
    assertResearchOwner(project.id);
    if (JSON.stringify(currentProjectFiles(project.id)) !== JSON.stringify(current)) throw new Error("FILE_CONFLICT: editor buffers changed during publication.");
    const committed = { ...generation, status: "committed" as const, diagnostic: null };
    const session: SavedSession = { id: project.id, projectName: project.name, fileContents: merged.files, fileTree: fileTree(merged.files), openTabs: ["README.md", "configs/effective.json"], activeFile: "README.md", expandedFolders: ["configs", "src", "research"], updatedAt: Date.now(), sourceKey: "research" };
    const assets: ProjectAssetDraft[] = [
      ...spec.sources.map(source => ({ id: source.documentId, name: source.title, type: "researchDocument" as const, module: "research" as const, status: "ready" as const, metadata: { hash: source.hash, role: source.role, arxivId: source.arxivId } })),
      { id: spec.sessionId, name: spec.title, type: "researchSession", module: "research", status: "ready", metadata: { sessionId: spec.sessionId } },
      { id: spec.id, name: `${spec.title} · specification r${spec.revision}`, type: "researchSpec", module: "research", status: "ready", inputs: spec.sources.map(s => s.documentId), metadata: { specId: spec.id, hash: spec.hash } },
      { id: generation.id, name: "Research generated project", type: "researchGeneration", module: "research", status: "ready", inputs: [spec.id], metadata: { generationId: generation.id, target: generation.target, validation: generation.validation, specHash: spec.hash, configHash: generation.configHash } },
      { id: `${spec.sessionId}-code`, name: "Editable research code", type: "generatedCode", module: "code", status: "ready", inputs: [generation.id], metadata: { paths: Object.keys(generation.files), generationId: generation.id } },
      { id: generation.id + '-graph', name: spec.title + ' · pinned architecture', type: 'modelGraph', module: 'modelBuilder', status: 'ready', inputs: [generation.id], metadata: { graph: JSON.parse(generation.files['.dlway/model/graph.json']), researchAuthority: 'code' } },
    ];
    const savedProject = await commitProjectBatch(project.id, expected, assets, session, committed, { modelGraphId: generation.id + '-graph' });
    durable = committed;
    const researchSession = await getSession(spec.sessionId);
    if (researchSession.latestSpecId === spec.id) await updateSession(researchSession, { state: 'generated', diagnostic: null });
    if (root) {
      await writeDirectory(root, '.dlway/project.json', JSON.stringify(savedProject, null, 2));
      await writeDirectory(root, ".dlway/research/publication.json", JSON.stringify({ generationId: generation.id, status: "committed", hashes: generation.hashes }));
    }
    const workspace = getWorkspace();
    if (workspace.projectId === project.id && workspace.projectOpened) await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Editor acknowledgement timed out; durable files are saved. Reopen the project.")), 5000);
      window.dispatchEvent(new CustomEvent("studio:applyFileChanges", { detail: { projectId: project.id, files: merged.files, deletions: merged.deletions, skipDisk: true, acknowledge: (error?: string) => { clearTimeout(timer); if (error) reject(new Error(error)); else resolve(); } } }));
    });
    notifyResearch(project.id); return committed;
  } catch (error) {
    const diagnostic = error instanceof Error ? error.message : 'Publication failed.';
    if (durable) {
      const saved = { ...durable, diagnostic: 'Files are saved. Reopen the project to refresh the editor: ' + diagnostic };
      await saveGeneration(saved); return saved;
    }
    let recovery = '';
    if (journalCreated) try { await recoverPublication(staged); } catch (failure) { recovery = ' Folder recovery is pending: ' + (failure instanceof Error ? failure.message : 'Reconnect the folder.'); }
    await saveGeneration({ ...staged, status: "rollback_required", diagnostic: diagnostic + recovery }); throw error;
  }
}
