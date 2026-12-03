// How a pipeline step that is about to write to a database asks a person. The step doesn't know about screens: it calls the handler registered here, and whatever is showing the
// question (the dialog mounted in Studio) answers. Where nobody is registered — a test, a run nobody started by hand — the step can't be approved, and says so.

import type { WriteKind, WriteRequirement } from "@/lib/database/write/policy";
import type { WriteCounts } from "@/lib/database/write/log";

export interface WriteApprovalRequest {
  requirement: WriteRequirement;
  connectionName: string;
  /** schema.table. */
  table: string;
  kind: WriteKind;
  rows: number;
  /** What has to be typed when the requirement is "typed". */
  confirmationText: string;
  /** For a dry run: what the write would do, as the server counted it inside a transaction it rolled back. */
  preview?: WriteCounts;
  /** The pipeline this belongs to, for the person's orientation. */
  pipelineName?: string;
}

export type WriteApprovalAnswer = { approved: true; typed?: string } | { approved: false };
export type WriteApprovalHandler = (request: WriteApprovalRequest, signal?: AbortSignal) => Promise<WriteApprovalAnswer>;

let registered: WriteApprovalHandler | null = null;

export function setWriteApprovalHandler(handler: WriteApprovalHandler | null): void {
  registered = handler;
}

export function getWriteApprovalHandler(): WriteApprovalHandler | null {
  return registered;
}

export interface PendingApproval {
  id: string;
  request: WriteApprovalRequest;
  createdAt: number;
}

/** A question nobody answers for this long is answered "no": a run shouldn't hold a write open forever. */
export const APPROVAL_TIMEOUT_MS = 30 * 60_000;

/** The questions waiting for an answer, in the order they were asked. The dialog subscribes to it; the handler it hands out is what a step calls. */
export function createApprovalQueue(options: { timeoutMs?: number } = {}) {
  const timeoutMs = options.timeoutMs ?? APPROVAL_TIMEOUT_MS;
  const waiting = new Map<string, { pending: PendingApproval; settle: (answer: WriteApprovalAnswer) => void }>();
  const listeners = new Set<() => void>();
  let counter = 0;
  const notify = () => listeners.forEach((listener) => listener());

  const request: WriteApprovalHandler = (req, signal) =>
    new Promise<WriteApprovalAnswer>((resolve) => {
      const id = `approval-${++counter}`;
      if (signal?.aborted) return resolve({ approved: false });
      const settle = (answer: WriteApprovalAnswer) => {
        if (!waiting.has(id)) return;
        waiting.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(answer);
        notify();
      };
      const onAbort = () => settle({ approved: false });
      signal?.addEventListener("abort", onAbort);
      // Only ever fires later, after `settle` and `timer` both exist.
      const timer = setTimeout(() => settle({ approved: false }), timeoutMs);
      waiting.set(id, { pending: { id, request: req, createdAt: Date.now() }, settle });
      notify();
    });

  return {
    request,
    pending: (): PendingApproval[] => [...waiting.values()].map((entry) => entry.pending),
    answer(id: string, answer: WriteApprovalAnswer): void {
      waiting.get(id)?.settle(answer);
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
