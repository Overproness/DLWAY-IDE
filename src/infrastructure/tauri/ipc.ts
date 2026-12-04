// The Tauri calls (invoke, channels, events), through whichever window owns the real bridge.
//
// The IDE window has Tauri's bridge. The Studio frame inside it gets a bridge of its own from Tauri, but
// Rust delivers channel messages and events to the *top* window only, so a callback registered from the frame
// is never called. The IDE therefore puts its own `invoke`, `Channel`, `listen` and the dialogs on
// `window.__dlwayTauri` (src/application/studio/ideBridge.ts), and everything in the frame calls those.
// (Tauri's frame bridge cannot be replaced: its properties are read-only.)
import * as core from '@tauri-apps/api/core';
import * as events from '@tauri-apps/api/event';
import { trustAware } from './untrusted';

export interface TauriBridge {
    invoke: typeof core.invoke;
    Channel: typeof core.Channel;
    listen: typeof events.listen;
    dialog: {
        open: (options?: Record<string, unknown>) => Promise<string | string[] | null>;
        save: (options?: Record<string, unknown>) => Promise<string | null>;
    };
}

declare global {
    interface Window {
        __dlwayTauri?: TauriBridge;
    }
}

/** The bridge of the top window when called from a frame inside it; this window's own otherwise. */
export function ipc(): Pick<TauriBridge, 'invoke' | 'Channel' | 'listen'> {
    try {
        const top = window.parent !== window ? window.parent.__dlwayTauri : undefined;
        if (top) return top;
    } catch {
        // A frame of another origin cannot reach its parent.
    }
    return { invoke: ownInvoke, Channel: core.Channel, listen: events.listen };
}

/** This window's invoke; a refusal for want of trust comes back as a plain message (./untrusted.ts). */
const ownInvoke = trustAware(core.invoke);
