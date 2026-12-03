"use client";

// What runs the model, and how its weights are stored. TensorFlow.js is how a model runs in the browser unless the person picks ONNX Runtime; the Python apps run on ONNX Runtime wherever the
// model can be exported (no TensorFlow to install) and on Keras otherwise. An ONNX choice is offered only after ONNX Runtime Web has been shown to give TensorFlow.js's numbers on the
// bundle's sample inputs and on others (OnnxGate.tsx); the weights can be stored smaller, with the size saved and the answers' change shown before it is chosen.

import { useEffect, useState } from "react";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { formatBytes } from "@/lib/deploy/card";
import { PRECISIONS, previewQuantization, quantizeArtifact, weightBytes, type QuantizationPreview } from "@/lib/deploy/quantize";
import type { WeightPrecision } from "@/lib/deploy/records";
import { Callout, HubButton, Segmented, Tag } from "../datahub/ui/hub";
import { Card, SectionHeader } from "../research/kit";
import { Caption } from "./ui";
import { loadTf } from "./studioTf";
import type { DeploymentController } from "./useDeployment";
import { WebgpuChoice } from "./WebgpuChoice";

function percent(n: number): string {
  return `${Math.round(n * 100)}%`;
}

/** What each smaller precision costs, measured once per model (not per render). */
export function usePreview(artifact: ModelArtifactFile | null, vocabSize: number | undefined): { key: string; items: QuantizationPreview[]; fullBytes: number } | null {
  const key = artifact ? `${artifact.modelName}|${artifact.savedAt}|${artifact.weightDataBase64.length}` : null;
  const [done, setDone] = useState<{ key: string; items: QuantizationPreview[]; fullBytes: number } | null>(null);
  useEffect(() => {
    if (!artifact || !key) return;
    let alive = true;
    void loadTf()
      .then((tf) => previewQuantization(tf, artifact, ["float16", "uint8"], vocabSize))
      .then((items) => alive && setDone({ key, items, fullBytes: weightBytes(quantizeArtifact(artifact, "float32")) }))
      .catch(() => alive && setDone({ key, items: [], fullBytes: 0 }));
    return () => {
      alive = false;
    };
    // The preview is of the model the key names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return done && done.key === key ? done : null;
}

function OnnxStatus({ controller }: { controller: DeploymentController }) {
  const { state, retry } = controller.gate;
  switch (state.status) {
    case "off":
      return <p className="text-[12px] text-muted-foreground">The ONNX file is written once the model is ready.</p>;
    case "checking":
      return <p className="text-[12px] text-muted-foreground">{state.stage}… ONNX is offered once ONNX Runtime Web gives TensorFlow.js&apos;s numbers.</p>;
    case "unavailable":
      return (
        <Callout tone="neutral">
          This model cannot be written as ONNX yet: {state.unsupported.map((u) => `${u.layer} (${u.reason})`).join("; ") || state.reason}. It runs on TensorFlow.js in the browser and on Keras in Python, as it always did.
        </Callout>
      );
    case "failed":
      return (
        <Callout
          tone="warn"
          actions={
            <HubButton size="sm" variant="outline" onClick={retry}>
              Check again
            </HubButton>
          }
        >
          {state.message} The model runs on TensorFlow.js in the browser and on Keras in Python.
        </Callout>
      );
    case "passed":
      return (
        <p className="text-[12px] text-muted-foreground">
          <Tag tone="success" filled mono={false}>
            ONNX offered
          </Tag>{" "}
          {state.verdict.message} The ONNX file is {formatBytes(state.onnxBytes)}.
        </p>
      );
  }
}

export function FormatCard({ controller }: { controller: DeploymentController }) {
  const { format, setFormat, gate, working } = controller;
  const artifact = working?.artifact ?? null;
  const signature = working?.resolved?.signature;
  const preview = usePreview(artifact, signature && signature.input.kind === "text" ? signature.input.tokenizer.vocabSize : undefined);
  const passed = gate.state.status === "passed";
  const fullBytes = preview?.fullBytes || null;
  const byPrecision = new Map(preview?.items.map((item) => [item.precision, item]));
  const note = (p: WeightPrecision): string => {
    if (p === "float32") return fullBytes ? formatBytes(fullBytes) : "…";
    const item = byPrecision.get(p);
    if (!preview) return "…";
    return item && !item.error ? `${formatBytes(item.bytes)}, ${percent(item.saved)} smaller` : "unavailable";
  };
  const chosen = byPrecision.get(format.weights);
  // The build is made at the precision chosen, so its held-out score (the Checks section's) is the smaller model's score on the data's own rows.
  const heldOut = controller.build.report?.results.find((r) => r.id === "heldOut" && (r.status === "passed" || r.status === "warning"));

  return (
    <Card className="space-y-4 p-4">
      <SectionHeader level={3} title="How the model runs" description="The same model, run by another library, with the same answers. Nothing changes under a published page until you publish again." />
      <div className="grid gap-4 @2xl:grid-cols-2">
        <div className="space-y-1.5">
          <Caption>In the browser</Caption>
          <Segmented
            size="sm"
            value={format.web}
            onChange={(web) => setFormat({ web })}
            options={[
              { value: "tfjs", label: "TensorFlow.js" },
              { value: "onnx", label: "ONNX Runtime Web", disabled: !passed, title: passed ? undefined : "Offered once the ONNX export has been shown to give TensorFlow.js's numbers" },
            ]}
          />
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            {format.web === "onnx" && !passed
              ? "ONNX is chosen but not offered yet, so the page runs on TensorFlow.js."
              : format.web === "onnx"
                ? "The page loads ONNX Runtime Web (a 50 KB script and a 13 MB engine, kept by the browser) instead of TensorFlow.js (1.5 MB)."
                : "The page loads TensorFlow.js (1.5 MB from a CDN, kept by the browser)."}
          </p>
        </div>
        <div className="space-y-1.5">
          <Caption>In Python</Caption>
          <Segmented
            size="sm"
            value={format.python}
            onChange={(python) => setFormat({ python })}
            options={[
              { value: "auto", label: "ONNX Runtime, where it can" },
              { value: "keras", label: "Keras" },
            ]}
          />
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            {controller.build.variants?.python
              ? "The Python apps run on ONNX Runtime: a small install, with no TensorFlow."
              : format.python === "keras"
                ? "The Python apps run on Keras with TensorFlow, a large install."
                : "Until the ONNX export is offered, the Python apps run on Keras with TensorFlow."}
          </p>
        </div>
      </div>
      <OnnxStatus controller={controller} />
      <WebgpuChoice engine={format.web === "onnx" && passed ? "onnx" : "tfjs"} on={format.webgpu} onChange={(webgpu) => setFormat({ webgpu })} />

      <div className="space-y-1.5 border-t border-border pt-3.5">
        <Caption>Weights in the TensorFlow.js files</Caption>
        <Segmented
          size="sm"
          value={format.weights}
          onChange={(weights) => setFormat({ weights })}
          options={PRECISIONS.map((p) => ({ value: p.id, label: p.label, title: `${p.blurb} ${note(p.id)}` }))}
        />
        <p className="text-[11.5px] leading-snug text-muted-foreground">
          {PRECISIONS.map((p) => `${p.label}: ${note(p.id)}`).join(" · ")}
        </p>
        {chosen && !chosen.error && format.weights !== "float32" && (
          <p className="text-[12px] text-hub-warn">
            The answers move by up to {chosen.worstDifference < 0.001 ? chosen.worstDifference.toExponential(1) : chosen.worstDifference.toFixed(4)} (the numbers the model gives are around {chosen.typicalOutput < 0.01 ? chosen.typicalOutput.toExponential(1) : chosen.typicalOutput.toFixed(2)})
            {chosen.changedAnswers > 0 ? `, and it picked another class on ${chosen.changedAnswers} of ${chosen.inputs} inputs.` : `, and it picked the same class on all ${chosen.inputs} inputs.`} Measured on inputs made from the shape of what the model reads{heldOut ? "." : ", not on your data's held-out rows, so score the smaller model on your own data before relying on it."}
          </p>
        )}
        {heldOut && format.weights !== "float32" && (
          <p className={`text-[12px] ${heldOut.status === "warning" ? "text-hub-warn" : "text-muted-foreground"}`}>On your data&apos;s held-out rows, at this precision: {heldOut.message.replace(/^Scored /, "scored ")}</p>
        )}
        {format.weights !== "float32" && <p className="text-[11.5px] leading-snug text-muted-foreground">The ONNX file is written from the same numbers, as 32-bit values, so it stays the same size.</p>}
      </div>
    </Card>
  );
}
