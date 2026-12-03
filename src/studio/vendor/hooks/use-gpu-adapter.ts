import { useCallback, useEffect, useState } from "react";

export interface GPUAdapterInfo {
  vendor: string;
  architecture: string;
  description: string;
}

export type GPUKind = "dedicated" | "integrated" | "software" | "unknown";

// WebGPU has no standard "is this discrete" flag, so this is best-effort —
// it's only used to surface a warning/badge, never to change backend behavior.
const DISCRETE_HINTS = [/rtx/i, /gtx/i, /quadro/i, /radeon rx/i, /radeon pro/i, /\barc a\d/i, /\barc b\d/i, /a100|h100|v100|titan/i];
const INTEGRATED_HINTS = [/iris/i, /uhd graphics/i, /\bhd graphics\b/i, /vega \d/i, /radeon\(tm\) graphics/i, /radeon graphics/i, /\b\d{3,4}m\b/i];

export function classifyAdapter(info: GPUAdapterInfo, isFallbackAdapter?: boolean): GPUKind {
  if (isFallbackAdapter) return "software";
  const text = `${info.vendor} ${info.architecture} ${info.description}`;
  if (DISCRETE_HINTS.some((r) => r.test(text))) return "dedicated";
  if (INTEGRATED_HINTS.some((r) => r.test(text))) return "integrated";
  return "unknown";
}

interface GPUAdapterState {
  checked: boolean;
  info: GPUAdapterInfo | null;
  kind: GPUKind;
  warning: string | null;
}

// Queries the WebGPU adapter once (lazily, on demand) and classifies it as
// dedicated/integrated/software so the UI can warn when training isn't
// landing on the GPU the user expects.
export function useGPUAdapter() {
  const [state, setState] = useState<GPUAdapterState>({
    checked: false,
    info: null,
    kind: "unknown",
    warning: null,
  });

  const check = useCallback(async () => {
    if (state.checked) return;
    if (!("gpu" in navigator)) {
      setState({ checked: true, info: null, kind: "unknown", warning: null });
      return;
    }
    try {
      const gpu = (navigator as any).gpu;
      const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter?.info) {
        setState({ checked: true, info: null, kind: "unknown", warning: null });
        return;
      }
      const info: GPUAdapterInfo = {
        vendor: adapter.info.vendor || "Unknown",
        architecture: adapter.info.architecture || "Unknown",
        description: adapter.info.description || "Unknown",
      };
      const kind = classifyAdapter(info, adapter.isFallbackAdapter);

      let warning: string | null = null;
      if (kind === "software") {
        warning = "This is a software/fallback adapter — no hardware GPU acceleration is active.";
      } else if (kind === "integrated") {
        let sameAsLowPower = false;
        try {
          const lowPowerAdapter = await gpu.requestAdapter({ powerPreference: "low-power" });
          const lpDesc = lowPowerAdapter?.info?.description || lowPowerAdapter?.info?.architecture;
          sameAsLowPower = !!lpDesc && lpDesc === (adapter.info.description || adapter.info.architecture);
        } catch {
          // ignore — fall through with the name-based warning alone
        }
        warning =
          `Detected what looks like an integrated GPU (${info.description || info.vendor}) despite requesting "high-performance". ` +
          (sameAsLowPower
            ? "The browser returned the same adapter for low-power and high-performance requests, so it isn't offering your dedicated GPU as a choice. "
            : "") +
          "Check your OS/driver GPU settings (e.g. Windows Settings → Display → Graphics, or NVIDIA Control Panel) and force this browser to use the dedicated GPU.";
      }

      setState({ checked: true, info, kind, warning });
    } catch {
      setState({ checked: true, info: null, kind: "unknown", warning: null });
    }
  }, [state.checked]);

  return { ...state, check };
}
