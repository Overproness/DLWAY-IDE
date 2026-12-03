// Adding a library's script to the page, under its integrity hash, and doing a slow thing only once. The widget loads a model's library this way, and the runtime a WebGPU build (gpu.ts).

/** Adds a script to the page and waits for it to run. A script from another site is held to `integrity`. */
export function loadScript(src: string, integrity?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    if (integrity) {
      script.integrity = integrity;
      script.crossOrigin = "anonymous";
    }
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.appendChild(script);
  });
}

const pending = new Map<string, Promise<unknown>>();

/** Runs `load` once for a key, and hands every later ask the same promise. A failure is not kept, so the next ask tries again. */
export function once<T>(key: string, load: () => Promise<T>): Promise<T> {
  let promise = pending.get(key) as Promise<T> | undefined;
  if (!promise) {
    promise = load();
    pending.set(key, promise);
    promise.catch(() => pending.delete(key));
  }
  return promise;
}
