// `@tauri-apps/api/core` inside the Studio frame. The frame's own Tauri bridge cannot receive channel messages
// (see src/infrastructure/tauri/ipc.ts), so these go through the IDE window's bridge. Outside the IDE (the
// Studio page opened on its own) they are Tauri's own.
import type { Channel as RealChannel } from '../../../../node_modules/@tauri-apps/api/core.js';
import * as real from '../../../../node_modules/@tauri-apps/api/core.js';
import { ipc } from '../../../infrastructure/tauri/ipc';

type Payload = Record<string, unknown> | number[] | ArrayBuffer | Uint8Array | undefined;

/** Bytes made in the frame are given to the IDE window as a view of its own realm, where Tauri's checks for binary
 * bodies look. The view shares the frame's buffer: nothing is copied (docs/native-port/03 step 3). */
function inParentRealm(args: Payload): Payload {
    if (args === undefined || args === null || typeof args !== 'object' || Array.isArray(args)) return args;
    const parent = window.parent as unknown as { Uint8Array: typeof Uint8Array };
    if (window.parent === window) return args;
    if (ArrayBuffer.isView(args)) return new parent.Uint8Array(args.buffer as ArrayBuffer, args.byteOffset, args.byteLength);
    if (Object.prototype.toString.call(args) === '[object ArrayBuffer]') return new parent.Uint8Array(args as ArrayBuffer);
    return args;
}

export const invoke: typeof real.invoke = (command, args, options) => ipc().invoke(command, inParentRealm(args as Payload) as never, options);

export type Channel<T = unknown> = RealChannel<T>;
export const Channel = new Proxy(real.Channel, {
    construct: (_target, args) => Reflect.construct(ipc().Channel, args),
}) as typeof real.Channel;

export const transformCallback = real.transformCallback;
export const convertFileSrc = real.convertFileSrc;
export const isTauri = real.isTauri;
