// The native engine has no network access (that is what keeps SQL inside its folder). Data read in place
// from a bucket, Hugging Face or a public link goes to the web's WebAssembly engine, as on the website:
// a handle that meets such a read moves over, taking the files it registered with it.
import type { EngineHandle } from '@/lib/dataHub/engine/types';
import { NATIVE_SESSION, nativeSessionOf } from './session';

const REMOTE_SCAN = /(\bfrom|\bjoin|\bread_\w+|\bparquet_\w+)\s*\(?\s*\[?\s*'(s3|s3a|s3n|gcs|gs|r2|az|azure|abfss?|hf|https?):\/\//i;
const REMOTE_SETTING = /\bset\s+(global\s+|session\s+|local\s+)?s3_/i;

/** SQL only the WebAssembly engine can run: it reads over the network, or sets up how to. */
export const readsOverNetwork = (sql: string) => REMOTE_SCAN.test(sql) || REMOTE_SETTING.test(sql);

export function withRemoteFallback(native: EngineHandle, web: () => Promise<EngineHandle>): EngineHandle {
    const registered = new Map<string, File | Blob>();
    let current = native;
    let moved: Promise<EngineHandle> | null = null;

    const move = () =>
        (moved ??= web().then(async (engine) => {
            for (const [name, file] of registered) await engine.registerFile(name, file);
            await native.close().catch(() => {});
            return (current = engine);
        }));
    const engineFor = async (sql: string) => (current === native && readsOverNetwork(sql) ? move() : current);

    const handle: EngineHandle = {
        query: async (sql) => (await engineFor(sql)).query(sql),
        queryArrow: async (sql) => (await engineFor(sql)).queryArrow(sql),
        async registerFile(name, file) {
            await current.registerFile(name, file);
            registered.set(name, file);
        },
        registerFileURL: async (name, url) => (await move()).registerFileURL(name, url),
        readFile: (name) => current.readFile(name),
        async dropFile(name) {
            registered.delete(name);
            await current.dropFile(name);
        },
        close: () => current.close(),
    };
    // Work done in Rust in one call goes to the native engine only while it is the one in use.
    Object.defineProperty(handle, NATIVE_SESSION, { value: () => (current === native ? nativeSessionOf(native) : null) });
    return handle;
}
