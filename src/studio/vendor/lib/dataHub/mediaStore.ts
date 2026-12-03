import { getBlob } from "./storage";
import { getBlobByHash } from "./storage/opfs";
import { getActiveProject } from "@/lib/project-store";

/**
 * Single entry point for resolving a `media_ref` manifest cell back into bytes. `ref` can be a
 * real, chunk-3 per-project content hash (DataHub.tsx's Stage 4 ingest wiring, 2026-09-09), a
 * "legacy-<opfsKey>" placeholder, or — for anything ingested before that wiring — a raw flat
 * OPFS key with neither shape; the per-project resolver handles the first two transparently and
 * resolves to nothing for the third, falling through to the direct legacy lookup exactly as
 * before. getActiveProject() is a plain, non-hook accessor, the same pattern cursor.ts's
 * openCursor() already uses for this. See public/tfjs-worker.js's dlwayResolveMediaBlob for the
 * equivalent (necessarily separate, hand-ported) resolution used by model training, which can't
 * import this module.
 */
export async function resolveMediaRef(ref: string): Promise<Blob | null> {
  const projectId = getActiveProject()?.id;
  return (projectId ? await getBlobByHash(projectId, ref) : null) ?? (await getBlob(ref));
}
