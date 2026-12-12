// What a page does when a TensorFlow.js worker's script asks it for something with `dlway.pull(request)` (a page of a table, say): the run's handler answers, or the script is told why
// it cannot. Typed arrays in the answer's `transfer` are moved to the worker, not copied.

export type PullHandler = (request: unknown) => Promise<{ value: unknown; transfer?: Transferable[] }> | { value: unknown; transfer?: Transferable[] };

export function answerPull(worker: { postMessage(message: unknown, transfer?: Transferable[]): void } | null, onPull: PullHandler | undefined, requestId: unknown, request: unknown): void {
  if (!worker) return;
  const reply = (message: Record<string, unknown>, transfer: Transferable[] = []) => {
    // a worker terminated meanwhile has nobody left to hear it
    try {
      worker.postMessage({ type: "pull-result", requestId, ...message }, transfer);
    } catch {
      /* the worker is gone */
    }
  };
  if (!onPull) return reply({ error: "This run has nothing to answer a pull." });
  void Promise.resolve()
    .then(() => onPull(request))
    .then(
      (answer) => reply({ value: answer.value }, answer.transfer),
      (err) => reply({ error: err instanceof Error ? err.message : String(err) }),
    );
}
