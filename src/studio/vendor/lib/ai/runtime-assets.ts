import { ownCopiesActive, ownCopyPath } from "@/lib/net/ownCopies";

/** Build-time mirror configuration. The mirror preserves hostname/path under this base. Without a mirror, the libraries this site serves
 *  itself (lib/net/ownCopies.ts) come from here and everything else from its CDN. */
export function runtimeAssetUrl(url: string): string {
  const base = process.env.NEXT_PUBLIC_STUDIO_RUNTIME_ASSET_BASE?.replace(/\/$/, "");
  if (!base) return ownCopyPath(url) ?? url;
  if (!base.startsWith("/") && !base.startsWith("https://")) throw new Error("Runtime assets require a same-origin path or an HTTPS internal mirror.");
  const source = new URL(url);
  return `${base}/${source.hostname}${source.pathname}${source.search}`;
}
/** A worker's address, carrying what it needs to find its libraries: the mirror, or `own=1` when this site serves its own copies (the
 *  worker then reads their list from /runtime-assets/own-copies.js). */
export function runtimeWorkerUrl(path: string): string {
  const base = process.env.NEXT_PUBLIC_STUDIO_RUNTIME_ASSET_BASE;
  if (base) return `${path}?assetBase=${encodeURIComponent(base)}`;
  return ownCopiesActive() ? `${path}?own=1` : path;
}
/** Internal mirrors must include each selected model and its exact revision. No remote fallback. */
export function configureInternalModels(env: { allowRemoteModels: boolean; allowLocalModels: boolean; localModelPath: string; backends?: unknown }) {
  const modelBase = process.env.NEXT_PUBLIC_STUDIO_MODEL_BASE;
  if (modelBase) {
    if (!modelBase.startsWith("/") && !modelBase.startsWith("https://")) throw new Error("Model mirrors require a same-origin path or HTTPS.");
    env.allowRemoteModels = false; env.allowLocalModels = true; env.localModelPath = modelBase.replace(/\/$/, "") + "/";
  }
  const backend = env.backends as { onnx?: { wasm?: { wasmPaths?: string } } } | undefined;
  if (process.env.NEXT_PUBLIC_STUDIO_RUNTIME_ASSET_BASE && backend?.onnx?.wasm) backend.onnx.wasm.wasmPaths = runtimeAssetUrl("https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0-dev.20260416-b7804b056c/dist/");
}
