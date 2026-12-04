// What passes between the page Dropbox sends the browser back to (app/oauth/callback/dropbox) and the window that asked for the sign-in. Dropbox puts a one-time code and the `state` it
// was given in the address; the callback page reads them once, takes them out of the address, and hands them to the asking window on a channel named after the `state`, which only that
// window is listening on. The asking window swaps the code for a token with a request of its own: nothing passes through DLWAY's server.
//
// Kept apart from auth.ts so the callback page loads nothing but this.

export const DROPBOX_CALLBACK_PATH = "/oauth/callback/dropbox";
export const DROPBOX_ANSWER_TYPE = "dlway-dropbox-answer";
/** What a `state` looks like: random, URL-safe and long enough to be unguessable. Anything else is not ours and is ignored. */
export const DROPBOX_STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export const dropboxAnswerChannel = (state: string) => `dlway-dropbox-${state}`;

export interface DropboxAnswer {
  type: typeof DROPBOX_ANSWER_TYPE;
  state: string;
  code?: string;
  error?: string;
  errorDescription?: string;
}

/** The answer in a callback address's query string, or null when it holds none that belongs to a DLWAY sign-in. */
export function answerFromAddress(search: string): DropboxAnswer | null {
  const params = new URLSearchParams(search);
  const state = params.get("state") ?? "";
  if (!DROPBOX_STATE_PATTERN.test(state)) return null;
  const error = params.get("error");
  if (error) return { type: DROPBOX_ANSWER_TYPE, state, error: error.slice(0, 60), errorDescription: (params.get("error_description") ?? "").slice(0, 200) };
  const code = params.get("code");
  return code ? { type: DROPBOX_ANSWER_TYPE, state, code } : null;
}

/** Whether something received on a channel or as a message is an answer for this `state`. */
export function isAnswerFor(data: unknown, state: string): data is DropboxAnswer {
  const answer = data as Partial<DropboxAnswer> | null;
  return !!answer && typeof answer === "object" && answer.type === DROPBOX_ANSWER_TYPE && answer.state === state && (typeof answer.code === "string" || typeof answer.error === "string");
}
