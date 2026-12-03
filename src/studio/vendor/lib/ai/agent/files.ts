import { commitProjectBatch, flushPendingProjectWrites, loadProject, loadSavedProjects, type SavedSession } from "@/lib/project-store";
import { getWorkspace } from "@/lib/workspace-store";
import { getDiskHandle } from "@/lib/idb/diskHandles";
import { currentProjectFiles, fileTree, writeDirectory } from "@/lib/research/generation/publish";
import { safeProjectPath } from "@/lib/research/generation/compile";
import type { CapabilityContext } from "./types";

export { currentProjectFiles };
export function assertAgentPath(path: string) {
  if (!safeProjectPath(path) || /(^|\/)(\.git|\.env[^/]*|credentials?)(\/|$)/i.test(path) || path.startsWith(".dlway/")) throw new Error("This path is outside the agent's permitted project files.");
}
export async function writeAgentFile(ctx: CapabilityContext, path: string, content: string, expectedContent: string | null = null) {
  assertAgentPath(path); ctx.signal.throwIfAborted();
  await flushPendingProjectWrites();
  const project = loadProject(ctx.projectId); if (!project) throw new Error("Project is unavailable.");
  const files = currentProjectFiles(ctx.projectId);
  const previous = files[path] ?? null;
  if (previous !== expectedContent && previous !== content) throw new Error("FILE_CONFLICT: this file exists or has changed. Review it before approving a replacement.");
  await ctx.recordFileChange?.(path, previous, content);
  const next = { ...files, [path]: content };
  const root = await getDiskHandle(ctx.projectId);
  if (root) {
    const permission = await (root as FileSystemDirectoryHandle & { queryPermission?: (options: { mode: "readwrite" }) => Promise<string> }).queryPermission?.({ mode: "readwrite" });
    if (permission && permission !== "granted") throw new Error("Reconnect the project folder before writing files.");
    let disk: string | null = null;
    try { let directory = root; const parts = path.split("/"), name = parts.pop()!; for (const part of parts) directory = await directory.getDirectoryHandle(part); disk = await (await (await directory.getFileHandle(name)).getFile()).text(); }
    catch (error) { if ((error as DOMException).name !== "NotFoundError") throw error; }
    if (disk !== previous && disk !== content) throw new Error("FILE_CONFLICT: the disk file changed outside Studio. Reconcile it before replacing it.");
    await writeDirectory(root, path, content);
  }
  if (JSON.stringify(currentProjectFiles(ctx.projectId)) !== JSON.stringify(files)) throw new Error("FILE_CONFLICT: editor contents changed while writing. The disk file is saved; reconcile it before continuing.");
  const existing = loadSavedProjects().find(item => item.id === ctx.projectId);
  const session: SavedSession = { ...existing, id: ctx.projectId, projectName: project.name, fileContents: next, fileTree: fileTree(next), openTabs: existing?.openTabs ?? [path], activeFile: existing?.activeFile ?? path, expandedFolders: existing?.expandedFolders ?? [], updatedAt: Date.now() };
  const assetId = `agent-file-${ctx.idempotencyKey}`;
  await commitProjectBatch(ctx.projectId, project.updatedAt, [{ id: assetId, name: path, type: "generatedCode", module: "code", status: "ready", metadata: { paths: [path], agentRunId: ctx.runId } }], session);
  const workspace = getWorkspace();
  if (workspace.projectId === ctx.projectId && workspace.projectOpened && typeof window !== "undefined") window.dispatchEvent(new CustomEvent("studio:applyFileChanges", { detail: { projectId: ctx.projectId, files: { [path]: content }, skipDisk: true } }));
  return { assetId, path };
}
