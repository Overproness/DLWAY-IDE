// DLWAY's own message, question and text-entry dialogs, drawn in the window (components/AppDialogs.tsx) instead of the operating
// system's: a browser alert/confirm/prompt in the desktop window is a GTK, WebView2 or Cocoa dialog that looks nothing like DLWAY and
// blocks the whole window. `installAppDialogs()` routes window.alert here too, so older code that calls it gets the same dialog.

export type DialogKind = 'info' | 'warning' | 'error';

export type AppDialogRequest =
    | { id: number; type: 'message'; title: string; message: string; kind: DialogKind; okLabel: string; resolve: () => void }
    | { id: number; type: 'confirm'; title: string; message: string; kind: DialogKind; okLabel: string; cancelLabel: string; resolve: (ok: boolean) => void }
    | { id: number; type: 'prompt'; title: string; message: string; label?: string; defaultValue: string; okLabel: string; placeholder?: string; resolve: (value: string | null) => void };

let queue: AppDialogRequest[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export const currentDialog = (): AppDialogRequest | null => queue[0] ?? null;
export function subscribeDialogs(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Closes the dialog on top with its answer, and shows the next one. */
export function settleDialog(id: number, answer: unknown): void {
    const dialog = queue.find((d) => d.id === id);
    if (!dialog) return;
    queue = queue.filter((d) => d.id !== id);
    changed();
    if (dialog.type === 'message') dialog.resolve();
    else if (dialog.type === 'confirm') dialog.resolve(answer === true);
    else dialog.resolve(typeof answer === 'string' ? answer : null);
}

function push(request: AppDialogRequest) {
    queue = [...queue, request];
    changed();
}

/** First line as the title when no title is given: most old alert() texts start with what happened. */
function split(text: string, title?: string): { title: string; message: string } {
    if (title) return { title, message: text };
    const lines = text.split('\n');
    if (lines.length > 1 && lines[0].length <= 80) return { title: lines[0], message: lines.slice(1).join('\n').trim() };
    return { title: 'DLWAY', message: text };
}

export function showMessage(text: string, options: { title?: string; kind?: DialogKind; okLabel?: string } = {}): Promise<void> {
    return new Promise((resolve) => {
        const { title, message } = split(text, options.title);
        const kind = options.kind ?? (/fail|error|could not|couldn't|cannot/i.test(text) ? 'error' : 'info');
        push({ id: nextId++, type: 'message', title, message, kind, okLabel: options.okLabel ?? 'OK', resolve });
    });
}

export function confirmDialog(text: string, options: { title?: string; kind?: DialogKind; okLabel?: string; cancelLabel?: string } = {}): Promise<boolean> {
    return new Promise((resolve) => {
        const { title, message } = split(text, options.title);
        push({ id: nextId++, type: 'confirm', title, message, kind: options.kind ?? 'warning', okLabel: options.okLabel ?? 'OK', cancelLabel: options.cancelLabel ?? 'Cancel', resolve });
    });
}

export function promptDialog(text: string, defaultValue = '', options: { title?: string; okLabel?: string; placeholder?: string } = {}): Promise<string | null> {
    return new Promise((resolve) => {
        const { title, message } = options.title ? { title: options.title, message: text } : { title: text, message: '' };
        push({ id: nextId++, type: 'prompt', title, message, defaultValue, okLabel: options.okLabel ?? 'OK', placeholder: options.placeholder, resolve });
    });
}

/** window.alert shows DLWAY's dialog (it does not block, which no caller relies on: alert returns nothing). */
export function installAppDialogs(): void {
    if (typeof window === 'undefined') return;
    window.alert = (message?: unknown) => {
        void showMessage(String(message ?? ''));
    };
}
