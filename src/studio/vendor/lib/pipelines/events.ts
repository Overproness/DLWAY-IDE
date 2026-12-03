// What happened to a pipeline, announced to whoever cares — today the project-folder mirror. A tiny
// publish/subscribe with no imports, so the stores that write pipelines (revisions, runs) can announce
// a change without knowing, or importing, anything that reacts to it.

export type PipelineEvent =
  | { kind: "draft" | "published"; projectId: string; definitionId: string }
  | { kind: "deleted"; projectId: string; definitionId: string }
  | { kind: "run"; projectId: string; definitionId: string; runId: string };

type Listener = (event: PipelineEvent) => void;

const listeners = new Set<Listener>();

export function subscribePipelineEvents(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells every listener. A listener that throws never affects the write that announced it, or the others. */
export function emitPipelineEvent(event: PipelineEvent): void {
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch {
      // A reaction failing is not the write's problem.
    }
  }
}
