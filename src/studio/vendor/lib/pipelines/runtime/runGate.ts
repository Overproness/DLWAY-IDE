// A place for the host to say "not now" to a run before it starts (the desktop: the same pipeline is running without the Studio, in Rust). The web has none: nothing is set, and every
// run is admitted as before. Every way of starting a run (the Run button, the scheduler, the agent, the API, a pipeline that runs another) goes through `startRun`, which asks here first.

export type RunGate = (projectId: string, definitionId: string) => Promise<string | null>;

let gate: RunGate | null = null;

/** Sets the host's gate (null removes it). It answers a sentence when the run must not start now, or null. */
export function setRunGate(next: RunGate | null): void {
  gate = next;
}

/** The sentence that stops a run of this pipeline, or null. A gate that throws never stops a run. */
export async function runGateMessage(projectId: string, definitionId: string): Promise<string | null> {
  if (!gate) return null;
  try {
    return await gate(projectId, definitionId);
  } catch {
    return null;
  }
}
