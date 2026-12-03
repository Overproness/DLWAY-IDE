"use client";

// A model made somewhere else, from the start screen: a TensorFlow.js model (its model.json and weight files, or the zip Teachable Machine gives, with a labels file where there is one) or an
// ONNX file. It is read here, in the browser, and nothing is uploaded. What the file says becomes the model's signature; what it cannot say is for the person to complete in the Inputs
// section.

import { useRef, useState } from "react";
import { FileUp, Loader2 } from "lucide-react";
import { formatBytes } from "@/lib/deploy/card";
import { expandZips, readTfjsModel, type PickedFile, type TfjsImport } from "@/lib/deploy/import/tfjs";
import { readOnnxFile, type OnnxFileInfo } from "@/lib/deploy/import/onnxReader";
import { resolveOnnxSignature } from "@/lib/deploy/import/onnxSignature";
import { describeInput } from "@/lib/deploy/runtime/describe";
import { resolveSignature } from "@/lib/deploy/signature/resolve";
import type { ResolvedSignature } from "@/lib/deploy/signature/types";
import { Callout, HubButton, Tag } from "../datahub/ui/hub";
import { Card, SectionHeader } from "../research/kit";
import { loadTf } from "./studioTf";
import type { DeploymentController } from "./useDeployment";

type ReadTfjs = Extract<TfjsImport, { ok: true }>;
interface ReadOnnx {
  fileName: string;
  bytes: Uint8Array;
  info: OnnxFileInfo;
  resolved: ResolvedSignature;
}

const describeOutputs = (resolved: ResolvedSignature) => (resolved.signature.outputs.length === 0 ? "not known yet" : resolved.signature.outputs.map((o) => (o.kind === "classes" || o.kind === "binary" ? `one of ${o.labels.join(", ")}` : o.kind === "number" ? "a number" : `${o.name} (raw numbers)`)).join("; "));

export function ImportStart({ controller }: { controller: DeploymentController }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [tfjs, setTfjs] = useState<ReadTfjs | null>(null);
  const [onnx, setOnnx] = useState<ReadOnnx | null>(null);

  const pick = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setBusy(true);
    setProblem(null);
    setTfjs(null);
    setOnnx(null);
    try {
      const picked: PickedFile[] = await Promise.all(Array.from(list).map(async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })));
      const expanded = await expandZips(picked);
      setNames(expanded.map((f) => f.name));
      const file = expanded.find((f) => /\.onnx$/i.test(f.name));
      if (file) {
        const info = readOnnxFile(file.bytes);
        setOnnx({ fileName: file.name, bytes: file.bytes, info, resolved: resolveOnnxSignature(info) });
      } else {
        const result = await readTfjsModel(picked, await loadTf());
        if (result.ok) setTfjs(result);
        else setProblem(result.reason);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  const tfjsSummary = tfjs ? resolveSignature({ artifact: tfjs.artifact, corrections: tfjs.corrections }) : null;
  const blocking = onnx?.resolved.findings.filter((f) => f.severity === "blocking") ?? [];

  return (
    <div className="flex flex-col gap-4">
      <Card className="space-y-3 p-4">
        <SectionHeader
          level={3}
          title="A model made somewhere else"
          description="Pick an ONNX file, or a TensorFlow.js model: its model.json together with the .bin files beside it (or the zip Teachable Machine gives you) and a labels file if there is one. The files are read in this browser and go nowhere else."
        />
        <div className="flex flex-wrap items-center gap-3">
          <input ref={input} id="import-files" type="file" multiple accept=".json,.bin,.zip,.txt,.onnx" className="sr-only" aria-label="Model files" onChange={(e) => void pick(e.target.files)} />
          <HubButton variant="gradient" busy={busy} onClick={() => input.current?.click()}>
            <FileUp className="mr-1.5 h-3.5 w-3.5" /> Choose the files
          </HubButton>
          {names.length > 0 && <span className="min-w-0 truncate font-mono text-[11.5px] text-muted-foreground">{names.join(" · ")}</span>}
          {busy && (
            <span className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading the model…
            </span>
          )}
        </div>
        {problem && <Callout tone="danger">{problem}</Callout>}
      </Card>

      {tfjs && tfjsSummary && (
        <Card className="space-y-3 p-4" tone="accent">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold tracking-tight text-foreground">{tfjs.artifact.modelName}</h3>
            <Tag tone={tfjs.source === "teachable-machine" ? "accent" : "neutral"} filled mono={false}>
              {tfjs.source === "teachable-machine" ? "Teachable Machine" : "TensorFlow.js layers model"}
            </Tag>
            <span className="font-mono text-[11px] text-muted-foreground">{formatBytes(Math.floor((tfjs.artifact.weightDataBase64.length * 3) / 4))} of weights</span>
          </div>
          <p className="text-[12.5px] text-muted-foreground">
            Takes: {describeInput(tfjsSummary.signature.input)}. Gives: {describeOutputs(tfjsSummary)}.
          </p>
          {tfjs.notes.length > 0 && (
            <ul className="space-y-1">
              {tfjs.notes.map((note) => (
                <li key={note}>
                  <Callout tone="neutral">{note}</Callout>
                </li>
              ))}
            </ul>
          )}
          <div>
            <HubButton variant="gradient" onClick={() => void controller.deployImported(tfjs.artifact, tfjs.corrections)}>
              Deploy it
            </HubButton>
          </div>
        </Card>
      )}

      {onnx && (
        <Card className="space-y-3 p-4" tone="accent">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold tracking-tight text-foreground">{onnx.fileName}</h3>
            <Tag tone="neutral" filled mono={false}>
              ONNX{onnx.info.producer ? `, made by ${onnx.info.producer}` : ""}
            </Tag>
            <span className="font-mono text-[11px] text-muted-foreground">
              {formatBytes(onnx.bytes.length)} · {onnx.info.parameters.toLocaleString()} numbers · opset {onnx.info.opset}
            </span>
          </div>
          <p className="text-[12.5px] text-muted-foreground">
            Takes: {describeInput(onnx.resolved.signature.input)}. Gives: {describeOutputs(onnx.resolved)}.
          </p>
          {onnx.resolved.findings
            .filter((f) => f.severity !== "info")
            .slice(0, 4)
            .map((finding) => (
              <Callout key={finding.id} tone={finding.severity === "blocking" ? "danger" : "neutral"}>
                {finding.message} {finding.fix}
              </Callout>
            ))}
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            What a file cannot say (what the columns and the classes are called, how pictures were scaled) is asked for next, in the Inputs section. The sample inputs the page is checked with are answered by ONNX Runtime itself, because nothing else has run this model.
          </p>
          <div>
            <HubButton variant="gradient" disabled={blocking.length > 0} title={blocking.length > 0 ? "The file has to be exported again first" : undefined} onClick={() => void controller.deployOnnx(onnx.fileName, onnx.bytes)}>
              Deploy it
            </HubButton>
          </div>
        </Card>
      )}
    </div>
  );
}
