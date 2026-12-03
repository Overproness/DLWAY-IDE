export class AIError extends Error {
  constructor(public code: string, message: string, public retryable = false, public status = 400, public retryAfterMs?: number) { super(message); this.name = "AIError"; }
}
export function errorEnvelope(error: unknown, requestId?: string) {
  const safe = error instanceof AIError ? error : new AIError("REQUEST_FAILED", "The request failed. Check the connection and retry.", false, 502);
  return { code: safe.code, message: safe.message, retryable: safe.retryable, retryAfterMs: safe.retryAfterMs, requestId };
}
