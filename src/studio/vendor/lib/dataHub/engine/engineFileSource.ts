// A file the data engine wrote (the result of `COPY (...) TO 'name'`), offered to `putBlob` as the thing to store. Reading the file back into the page and storing it costs several
// copies of its bytes (the result of a 10,000,000-row step peaked at 549 MB of heap for a 91 MB file); where the engine runs in this process (the desktop's native engine) the file
// is copied into the store by Rust while it is hashed (`lib/desktop/storageRoot.ts` `copyFromDisk` looks for `engineFile` and asks Rust, docs/native-port/19 "The saved file"), and the
// bytes never come to the page. Everywhere else (DuckDB-WASM on the website) `stream()` reads the file once and hands it over, which is the one copy the engine's own file needs.
import type { EngineHandle } from "./types";

export interface EngineFileSource {
  /** The engine and the name it knows the file by, for a host that can copy the file without the page. */
  readonly engineFile: { readonly engine: EngineHandle; readonly name: string };
  stream(): ReadableStream<Uint8Array>;
}

export function engineFileSource(engine: EngineHandle, name: string): EngineFileSource {
  return {
    engineFile: { engine, name },
    stream: () => {
      let sent = false;
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (sent) return;
          sent = true;
          controller.enqueue(await engine.readFile(name));
          controller.close();
        },
      });
    },
  };
}
