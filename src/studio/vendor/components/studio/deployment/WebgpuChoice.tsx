"use client";

// Whether a published page may run its model on WebGPU (module plan M11 §4.4; decided 30 November 2026: an option per deployment, off unless the person turns it on). The page then
// loads its library's WebGPU build only on a browser that has WebGPU, holds the model to its sample answers there, and otherwise runs as it does without the option
// (lib/deploy/runtime/gpu.ts). What it costs and what was measured is said here, so the choice is made knowing both.

import { formatBytes } from "@/lib/deploy/card";
import { ONNX_WASM_ENGINE_BYTES, ONNX_WEBGPU_ENGINE_BYTES, TFJS_WEBGPU_ENGINE_BYTES } from "@/lib/deploy/engineSizes";
import { Segmented } from "../datahub/ui/hub";
import { Caption } from "./ui";

export function WebgpuChoice({ engine, on, onChange }: { engine: "tfjs" | "onnx"; on: boolean; onChange: (on: boolean) => void }) {
  const usual = engine === "onnx" ? "WebAssembly" : "WebGL";
  return (
    <div className="space-y-1.5">
      <Caption>WebGPU</Caption>
      <Segmented
        size="sm"
        value={on ? "on" : "off"}
        onChange={(value) => onChange(value === "on")}
        options={[
          { value: "off", label: "Off" },
          { value: "on", label: "Where the visitor's browser has it" },
        ]}
      />
      <p className="text-[11.5px] leading-snug text-muted-foreground">
        {!on
          ? `The page runs on ${usual} on every device.`
          : engine === "onnx"
            ? `On a browser with WebGPU, the page fetches ONNX Runtime's WebGPU build (a ${formatBytes(ONNX_WEBGPU_ENGINE_BYTES)} engine in place of the ${formatBytes(ONNX_WASM_ENGINE_BYTES)} one), checks the model's sample answers on it, and runs there. Everywhere else, or if an answer differs, it runs on WebAssembly as it does now.`
            : `On a browser with WebGPU, the page also fetches TensorFlow.js's WebGPU back end (${formatBytes(TFJS_WEBGPU_ENGINE_BYTES)}), checks the model's sample answers on it, and runs there. Everywhere else, or if an answer differs, it runs on WebGL as it does now.`}{" "}
        {engine === "onnx"
          ? "Measured on one laptop, one answer at a time: WebGPU took 5 to 16 ms where WebAssembly took under 2 ms on small models, and was level on a 96 × 96 picture model."
          : "Measured on one laptop, one answer at a time: WebGPU took 4 to 8 ms where WebGL took 10 to 16 ms."}{" "}
        Larger models, phones, Firefox and Safari were not measured. The preview always runs the usual engine.
      </p>
    </div>
  );
}
