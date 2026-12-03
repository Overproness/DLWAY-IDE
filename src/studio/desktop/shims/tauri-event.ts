// `@tauri-apps/api/event` inside the Studio frame: listeners are registered through the IDE window's bridge,
// because Rust sends events to the top window only (see src/infrastructure/tauri/ipc.ts).
import * as real from '../../../../node_modules/@tauri-apps/api/event.js';
import { ipc } from '../../../infrastructure/tauri/ipc';

export const listen: typeof real.listen = (...args) => ipc().listen(...args);
export const once: typeof real.once = (event, handler, options) =>
    new Promise((resolve, reject) => {
        let stop: (() => void) | undefined;
        ipc()
            .listen(
                event,
                (e) => {
                    stop?.();
                    handler(e as never);
                },
                options,
            )
            .then((unlisten) => {
                stop = unlisten;
                resolve(unlisten);
            }, reject);
    });
export const emit = real.emit;
export const emitTo = real.emitTo;
export const TauriEvent = real.TauriEvent;
export type { Event, EventCallback, EventName, UnlistenFn } from '../../../../node_modules/@tauri-apps/api/event.js';
