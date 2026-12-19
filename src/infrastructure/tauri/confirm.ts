// A yes/no question to the person, in DLWAY's own dialog (application/ui/appDialogs.ts, drawn by components/AppDialogs.tsx).
// `window.confirm` here is the operating system's dialog (GTK, WebView2 or Cocoa), which looks nothing like DLWAY, and in the app
// window the dialog plugin even replaces it with a version that returns a promise, which `if (confirm(...))` read as yes.
import { confirmDialog } from '../../application/ui/appDialogs';

export async function confirmed(message: string, options: { title?: string; okLabel?: string; cancelLabel?: string; danger?: boolean } = {}): Promise<boolean> {
    const destructive = options.danger ?? /\b(delete|remove|discard|throw away|overwrite|revert|reset|erase|uninstall|close without saving)\b/i.test(message);
    return confirmDialog(message, { title: options.title, okLabel: options.okLabel, cancelLabel: options.cancelLabel, kind: destructive ? 'error' : 'warning' });
}
