// The Studio's own question, message and text-entry dialogs (components/ui/app-dialogs.tsx draws them). window.confirm,
// window.alert and window.prompt look like the operating system (a GTK, WebView2 or Cocoa box in the desktop app, the browser's
// grey box on the web) and freeze the page while they are open; these are drawn in the Studio's own style and do not.
//
// Framework-free: a queue the host component subscribes to. Each call returns a promise of the answer.

export type AskKind = "info" | "warning" | "danger";

export type AskRequest =
  | { id: number; type: "confirm"; title: string; message: string; kind: AskKind; okLabel: string; cancelLabel: string; resolve: (ok: boolean) => void }
  | { id: number; type: "message"; title: string; message: string; kind: AskKind; okLabel: string; resolve: () => void }
  | { id: number; type: "text"; title: string; message: string; defaultValue: string; placeholder?: string; okLabel: string; resolve: (value: string | null) => void };

let queue: AskRequest[] = [];
let nextId = 1;
let hosts = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export const currentAsk = (): AskRequest | null => queue[0] ?? null;

export function subscribeAsk(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The host says it is mounted; without one (a test, a page that has none) the browser's own dialogs answer instead. */
export function registerAskHost(): () => void {
  hosts += 1;
  return () => {
    hosts -= 1;
  };
}

/** Closes the dialog on top with its answer and shows the next one. */
export function settleAsk(id: number, answer: unknown): void {
  const request = queue.find((r) => r.id === id);
  if (!request) return;
  queue = queue.filter((r) => r.id !== id);
  changed();
  if (request.type === "confirm") request.resolve(answer === true);
  else if (request.type === "message") request.resolve();
  else request.resolve(typeof answer === "string" ? answer : null);
}

function push(request: AskRequest) {
  queue = [...queue, request];
  changed();
}

/** The first line as the title when it reads as one, the rest as the message. */
function titled(text: string, title?: string): { title: string; message: string } {
  if (title) return { title, message: text };
  const lines = text.split("\n");
  if (lines.length > 1 && lines[0].length <= 90) return { title: lines[0], message: lines.slice(1).join("\n").trim() };
  return { title: text.length <= 90 ? text : "Are you sure?", message: text.length <= 90 ? "" : text };
}

export interface AskConfirmOptions {
  title?: string;
  kind?: AskKind;
  okLabel?: string;
  cancelLabel?: string;
}

/** A yes/no question. Resolves true for OK. */
export function askConfirm(text: string, options: AskConfirmOptions = {}): Promise<boolean> {
  if (hosts === 0) return Promise.resolve(typeof window !== "undefined" && typeof window.confirm === "function" ? window.confirm(text) : false);
  return new Promise((resolve) => {
    const { title, message } = titled(text, options.title);
    push({ id: nextId++, type: "confirm", title, message, kind: options.kind ?? "warning", okLabel: options.okLabel ?? "OK", cancelLabel: options.cancelLabel ?? "Cancel", resolve });
  });
}

/** A message with one button. */
export function tell(text: string, options: { title?: string; kind?: AskKind; okLabel?: string } = {}): Promise<void> {
  if (hosts === 0) {
    if (typeof window !== "undefined" && typeof window.alert === "function") window.alert(text);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const { title, message } = titled(text, options.title);
    push({ id: nextId++, type: "message", title, message, kind: options.kind ?? "info", okLabel: options.okLabel ?? "OK", resolve });
  });
}

/** A line of text, or null when cancelled. */
export function askText(text: string, defaultValue = "", options: { title?: string; placeholder?: string; okLabel?: string } = {}): Promise<string | null> {
  if (hosts === 0) return Promise.resolve(typeof window !== "undefined" && typeof window.prompt === "function" ? window.prompt(text, defaultValue) : null);
  return new Promise((resolve) => {
    const { title, message } = options.title ? { title: options.title, message: text } : { title: text, message: "" };
    push({ id: nextId++, type: "text", title, message, defaultValue, placeholder: options.placeholder, okLabel: options.okLabel ?? "OK", resolve });
  });
}
