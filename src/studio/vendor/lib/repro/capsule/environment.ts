// What the page can say about where a run ran: the app's version and commit, the browser and the GPU. (The TensorFlow.js version, the backend and the flags are said by the worker
// that ran the run, public/tfjs-worker.js.) Each fact the browser will not give is null, never a default.

import version from "@/public/version.json";
import { classifyAdapter } from "@/hooks/use-gpu-adapter";
import type { BrowserFacts } from "./capture";

/** The version of this build of the app, as the build wrote it. */
export const APP_VERSION = { version: String(version.version), commit: typeof version.commit === "string" ? version.commit : null, buildTime: typeof version.buildTime === "string" ? version.buildTime : null };

interface NavigatorFacts {
  userAgentData?: { brands?: { brand: string; version: string }[]; platform?: string };
  platform?: string;
  deviceMemory?: number;
  hardwareConcurrency?: number;
  gpu?: { requestAdapter(options?: unknown): Promise<{ info?: { vendor?: string; architecture?: string; description?: string; device?: string }; isFallbackAdapter?: boolean } | null> };
}

/** The browser and the GPU it gives a page: from WebGPU when it has it, else from the renderer string WebGL gives. */
export async function readBrowserFacts(nav: NavigatorFacts | undefined = typeof navigator === "undefined" ? undefined : (navigator as unknown as NavigatorFacts)): Promise<BrowserFacts | null> {
  if (!nav) return null;
  const brands = nav.userAgentData?.brands?.filter((b) => !/not.?a.?brand/i.test(b.brand)).map((b) => `${b.brand} ${b.version}`).join(", ") || null;
  const facts: BrowserFacts = {
    brands,
    platform: nav.userAgentData?.platform ?? nav.platform ?? null,
    deviceMemoryGB: typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
    cores: typeof nav.hardwareConcurrency === "number" ? nav.hardwareConcurrency : null,
    gpu: null,
  };
  try {
    const adapter = nav.gpu ? await nav.gpu.requestAdapter({ powerPreference: "high-performance" }) : null;
    if (adapter?.info) {
      const info = { vendor: adapter.info.vendor || "", architecture: adapter.info.architecture || "", description: adapter.info.description || adapter.info.device || "" };
      facts.gpu = { vendor: info.vendor || null, architecture: info.architecture || null, description: info.description || null, kind: classifyAdapter({ vendor: info.vendor, architecture: info.architecture, description: info.description }, adapter.isFallbackAdapter) };
    }
  } catch {
    // WebGPU would not say
  }
  if (!facts.gpu) facts.gpu = webglRenderer();
  return facts;
}

/** The GPU as WebGL names it, when the browser lets a page read that. */
function webglRenderer(): BrowserFacts["gpu"] {
  try {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl") || canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    const extension = gl?.getExtension("WEBGL_debug_renderer_info");
    if (!gl || !extension) return null;
    const renderer = String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) ?? "");
    const vendor = String(gl.getParameter(extension.UNMASKED_VENDOR_WEBGL) ?? "");
    if (!renderer) return null;
    return { vendor: vendor || null, architecture: null, description: renderer, kind: classifyAdapter({ vendor, architecture: "", description: renderer }) };
  } catch {
    return null;
  }
}
