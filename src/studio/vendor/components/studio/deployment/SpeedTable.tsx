"use client";

// Size & speed: every way this model can run, side by side, measured on this device: what a visitor downloads the first time, what it holds in memory, how its answers
// compare with the full-precision ones, and how long a prediction takes. A phone can time the published page itself (the author turns that on under App) and give back a short
// code; pasting it here adds that device's own figures, so "it runs on a phone" becomes a number.

import { useEffect, useMemo, useState } from "react";
import { formatBytes } from "@/lib/deploy/card";
import { PRECISIONS } from "@/lib/deploy/quantize";
import { TFJS_WEBGPU_ENGINE_BYTES } from "@/lib/deploy/engineSizes";
import { buildSizeSpeedRows, ENGINE_LABEL, PRECISION_LABEL, suggestPrecision, type PastedResult, type PrecisionFacts } from "@/lib/deploy/sizeSpeed";
import { decodeResultCode, describeDevice } from "@/lib/deploy/share/code";
import { cn } from "@/lib/utils";
import { Callout, HubButton, Tag } from "../datahub/ui/hub";
import { Card, SectionHeader } from "../research/kit";
import { usePreview } from "./FormatCard";
import { Caption } from "./ui";
import type { DeploymentController } from "./useDeployment";

const ms = (v: number | null): string => (v === null ? "—" : v < 10 ? `${v.toFixed(1)} ms` : `${Math.round(v)} ms`);
const score = (v: number | null): string => (v === null ? "—" : v.toFixed(3));

/** The results pasted back from devices, kept in this browser for this deployment. */
function usePastedResults(deploymentId: string | undefined): [PastedResult[], (next: PastedResult[]) => void] {
  const key = deploymentId ? `dlway:deploy:devices:${deploymentId}` : null;
  const [state, setState] = useState<{ key: string | null; list: PastedResult[] }>({ key, list: [] });
  useEffect(() => {
    let list: PastedResult[] = [];
    try {
      list = key ? (JSON.parse(localStorage.getItem(key) ?? "[]") as PastedResult[]) : [];
    } catch {
      list = [];
    }
    // Only codes that still read as codes are kept.
    queueMicrotask(() => setState({ key, list: list.filter((r) => decodeResultCode(r.code).ok) }));
  }, [key]);
  const set = (list: PastedResult[]) => {
    setState({ key, list });
    try {
      if (key) localStorage.setItem(key, JSON.stringify(list));
    } catch {
      // Storage full or blocked: the list lives until the page is left.
    }
  };
  return [state.key === key ? state.list : [], set];
}

export function SpeedTable({ controller }: { controller: DeploymentController }) {
  const { working, frame, gate, format, setFormat, build } = controller;
  const artifact = working?.artifact ?? null;
  const signature = working?.resolved?.signature;
  const preview = usePreview(artifact, signature && signature.input.kind === "text" ? signature.input.tokenizer.vocabSize : undefined);
  const [pasted, setPasted] = usePastedResults(working?.deployment.asset.id);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  // The held-out score is measured on the build as it stands, so it belongs to the precision chosen.
  const heldOut = build.report?.results.find((r) => r.id === "heldOut" && (r.status === "passed" || r.status === "warning"))?.value ?? null;
  const precisions: PrecisionFacts[] = useMemo(
    () =>
      PRECISIONS.map(({ id }) => {
        const item = preview?.items.find((i) => i.precision === id);
        return {
          precision: id,
          bytes: id === "float32" ? (preview?.fullBytes || null) : item && !item.error ? item.bytes : null,
          worstDifference: id === "float32" || !item || item.error ? null : item.worstDifference,
          changedAnswers: id === "float32" || !item || item.error ? null : item.changedAnswers,
          inputs: id === "float32" || !item || item.error ? null : item.inputs,
          heldOut: id === format.weights ? heldOut : null,
        };
      }),
    [preview, format.weights, heldOut],
  );
  const onnxBytes = gate.state.status === "passed" ? gate.state.onnxBytes : null;
  const rows = useMemo(() => buildSizeSpeedRows({ precisions, onnx: onnxBytes === null ? null : { bytes: onnxBytes }, measured: frame.measured, webgpuOffered: format.webgpu }), [precisions, onnxBytes, frame.measured, format.webgpu]);
  const suggestion = useMemo(() => suggestPrecision(rows), [rows]);
  const current = (id: string): boolean => (id.startsWith("tfjs-") ? format.web === "tfjs" && id === `tfjs-${format.weights}` : format.web === "onnx" && (id.startsWith("onnx-wasm") || (format.webgpu && id.startsWith("onnx-webgpu"))));

  const add = () => {
    const decoded = decodeResultCode(text);
    if (!decoded.ok) return setProblem(decoded.reason);
    const code = text.trim().replace(/\s+/g, "");
    if (pasted.some((p) => p.code === code)) return setProblem("That result is already here.");
    setPasted([...pasted, { id: `${Date.now().toString(36)}-${pasted.length}`, code, result: decoded.result, addedAt: Date.now() }]);
    setText("");
    setProblem(null);
  };

  if (!working || rows.length === 0) return null;
  return (
    <Card className="space-y-3 p-4">
      <SectionHeader
        level={3}
        title="Size & speed"
        description="Every way this model can run, side by side. Download is what a visitor fetches the first time (the browser keeps it after that). Speed is measured on this device."
        right={
          <HubButton size="sm" variant="outline" disabled={!frame.loaded} onClick={() => void controller.measure()} title={frame.loaded ? undefined : "Measured once the preview has loaded the model"}>
            {frame.measured ? "Measure again" : "Measure on this device"}
          </HubButton>
        }
      />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-[12px]">
          <thead className="text-left font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">
            <tr>
              <th className="py-1.5 pr-3 font-normal">Runs on</th>
              <th className="pr-3 text-right font-normal">Download</th>
              <th className="pr-3 text-right font-normal">Memory</th>
              <th className="pr-3 text-right font-normal">Held-out score</th>
              <th className="pr-3 text-right font-normal">First</th>
              <th className="pr-3 text-right font-normal">Typical</th>
              <th className="font-normal">Answers against 32-bit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={cn("border-t border-border/60", current(row.id) && "bg-primary/[0.05]")}>
                <td className="py-1.5 pr-3">
                  <span className="font-medium">{ENGINE_LABEL[row.engine]}</span> · {PRECISION_LABEL[row.precision]}
                  {current(row.id) && (
                    <Tag tone="accent" mono={false} className="ml-1.5">
                      {row.engine === "onnx-webgpu" ? "chosen, where there is WebGPU" : "chosen"}
                    </Tag>
                  )}
                </td>
                <td className="pr-3 text-right font-mono tabular-nums" title={row.weightsBytes === null ? undefined : `${formatBytes(row.weightsBytes)} model + ${formatBytes(row.engineBytes)} engine`}>
                  {row.downloadBytes === null ? "…" : formatBytes(row.downloadBytes)}
                </td>
                <td className="pr-3 text-right font-mono tabular-nums">{row.memoryBytes === null ? "—" : formatBytes(row.memoryBytes)}</td>
                <td className="pr-3 text-right font-mono tabular-nums">{score(row.heldOut)}</td>
                <td className="pr-3 text-right font-mono tabular-nums">{ms(row.firstMs)}</td>
                <td className="pr-3 text-right font-mono tabular-nums" title={row.measuredOn ? `Measured on ${row.measuredOn}` : undefined}>
                  {ms(row.medianMs)}
                </td>
                <td className="text-muted-foreground">{row.answers}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11.5px] leading-snug text-muted-foreground">
        TensorFlow.js widens 16- and 8-bit weights to 32-bit when it loads them, so a prediction takes the same time at every precision: what a smaller one changes is the download and, a little, the answers. The held-out score is measured for the precision chosen; choose another to score it.
        {frame.measured ? "" : " Speed appears once the model is loaded in the preview and measured."} Answers are compared on inputs generated from the shape of what the model reads.
        {format.webgpu
          ? ` WebGPU is not measured here: the preview runs the usual engine. Turn on “Speed on this device” under App and open the published page to time it.${format.web === "tfjs" ? ` On a device with WebGPU, TensorFlow.js also fetches its WebGPU back end (${formatBytes(TFJS_WEBGPU_ENGINE_BYTES)}).` : ""}`
          : ""}
      </p>
      {suggestion && format.weights !== suggestion.precision && (
        <Callout
          tone="neutral"
          icon="↘"
          actions={
            <HubButton size="sm" variant="outline" onClick={() => setFormat({ weights: suggestion.precision })}>
              Use {PRECISION_LABEL[suggestion.precision]}
            </HubButton>
          }
        >
          {suggestion.text} Nothing changes until you choose it.
        </Callout>
      )}

      <div className="space-y-2 border-t border-border pt-3">
        <Caption>Measured on other devices</Caption>
        <p className="text-[11.5px] leading-snug text-muted-foreground">
          Turn on “Speed on this device” under App, publish, and open the page on a phone: it times the model there and shows a short code. Paste the code here. The code holds a coarse device and browser class and the timings, nothing else.
        </p>
        <div className="flex flex-wrap items-start gap-2">
          <input
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setProblem(null);
            }}
            onKeyDown={(e) => e.key === "Enter" && add()}
            placeholder="DL1~ios~safari~webgl~…"
            aria-label="Speed code from a device"
            className="h-8 min-w-[16rem] flex-1 rounded-md border border-input bg-background px-2 font-mono text-xs"
          />
          <HubButton size="md" variant="outline" disabled={!text.trim()} onClick={add}>
            Add
          </HubButton>
        </div>
        {problem && <p className="text-[12px] text-hub-danger">{problem}</p>}
        {pasted.length > 0 && (
          <ul className="divide-y divide-border/60 text-[12px]">
            {pasted.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-1.5">
                <span className="min-w-[10rem] font-medium">{describeDevice(entry.result)}</span>
                <span className="text-muted-foreground">{entry.result.backend}</span>
                <span className="font-mono tabular-nums">first {ms(entry.result.firstMs)}</span>
                <span className="font-mono tabular-nums">typical {ms(entry.result.medianMs)}</span>
                <span className="text-muted-foreground">
                  {entry.result.cores > 0 ? `${entry.result.cores} cores` : ""}
                  {entry.result.memoryGb > 0 ? `${entry.result.cores > 0 ? ", " : ""}${entry.result.memoryGb} GB` : ""}
                </span>
                <span className="flex-1" />
                <HubButton size="sm" variant="text" onClick={() => setPasted(pasted.filter((p) => p.id !== entry.id))} aria-label={`Remove ${describeDevice(entry.result)}`}>
                  Remove
                </HubButton>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
