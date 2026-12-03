// How a pipeline step that is about to publish asks a person to sign in. Publishing to Hugging Face needs a connection, and a sign-in lasts a few hours (a token the person pasted does
// not run out). The step does not know about screens: it calls the handler registered here, and whatever is showing the question (the dialog mounted in Studio) answers it, from a click, which
// is what the browser needs to open the sign-in's popup. Where nobody is registered, or the run was not started by hand, the step cannot ask and says what to do instead.

export interface SignInRequest {
  service: "huggingface";
  /** Why it is being asked, in words: not connected, or the sign-in has run out. */
  reason: string;
  /** The pipeline this belongs to, for the person's orientation. */
  pipelineName?: string;
  /** What is about to be published, for the same reason. */
  what?: string;
}

export type SignInAnswer = { signedIn: true } | { signedIn: false };
export type SignInHandler = (request: SignInRequest, signal?: AbortSignal) => Promise<SignInAnswer>;

let registered: SignInHandler | null = null;

export function setSignInHandler(handler: SignInHandler | null): void {
  registered = handler;
}

export function getSignInHandler(): SignInHandler | null {
  return registered;
}

export interface PendingSignIn {
  id: string;
  request: SignInRequest;
  createdAt: number;
}

/** A question nobody answers for this long is answered "no": a run should not wait for a person forever. */
export const SIGNIN_TIMEOUT_MS = 30 * 60_000;

/** The questions waiting for an answer, in the order they were asked. The dialog subscribes to it; the handler it hands out is what a step calls. */
export function createSignInQueue(options: { timeoutMs?: number } = {}) {
  const timeoutMs = options.timeoutMs ?? SIGNIN_TIMEOUT_MS;
  const waiting = new Map<string, { pending: PendingSignIn; settle: (answer: SignInAnswer) => void }>();
  const listeners = new Set<() => void>();
  let counter = 0;
  const notify = () => listeners.forEach((listener) => listener());

  const request: SignInHandler = (req, signal) =>
    new Promise<SignInAnswer>((resolve) => {
      const id = `signin-${++counter}`;
      if (signal?.aborted) return resolve({ signedIn: false });
      const settle = (answer: SignInAnswer) => {
        if (!waiting.has(id)) return;
        waiting.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(answer);
        notify();
      };
      const onAbort = () => settle({ signedIn: false });
      signal?.addEventListener("abort", onAbort);
      const timer = setTimeout(() => settle({ signedIn: false }), timeoutMs);
      waiting.set(id, { pending: { id, request: req, createdAt: Date.now() }, settle });
      notify();
    });

  return {
    request,
    pending: (): PendingSignIn[] => [...waiting.values()].map((entry) => entry.pending),
    answer(id: string, answer: SignInAnswer): void {
      waiting.get(id)?.settle(answer);
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
