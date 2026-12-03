import type { EngineHandle } from "./types";

/** Own file registrations for one UI session; closing its connection also releases
 * its files from the shared DuckDB instance, including remote Parquet shards. */
export function withScopedFiles(engine: EngineHandle): EngineHandle {
  const files = new Set<string>();
  let closing: Promise<void> | undefined;
  return {
    ...engine,
    async registerFile(name, file) {
      await engine.registerFile(name, file);
      files.add(name);
    },
    async registerFileURL(name, url) {
      await engine.registerFileURL(name, url);
      files.add(name);
    },
    async dropFile(name) {
      await engine.dropFile(name);
      files.delete(name);
    },
    close() {
      return closing ??= (async () => {
        try {
          await engine.close();
        } finally {
          await Promise.all([...files].map(name => engine.dropFile(name).catch(() => {})));
          files.clear();
        }
      })();
    },
  };
}
