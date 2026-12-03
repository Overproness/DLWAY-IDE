"use client";
// The classical models of the open project. Each deploys as a web page (scored by the Studio's own code, carried in the page), and can leave as a file other tools read: PMML (KNIME, R, JPMML,
// SAS, Spark) and ONNX (onnxruntime) for the models that can be written in them. A PMML or ONNX file made elsewhere can be brought in as a model of the project.

import { useEffect, useMemo, useRef, useState } from "react";
import { subscribeProject } from "@/lib/project-store";
import { downloadBlob } from "@/lib/download";
import { listClassicalModelAssets, loadClassicalModelOfAsset, registerClassicalModel } from "@/lib/ml/classical/register";
import { fromOnnx, onnxRefusal, toOnnx } from "@/lib/ml/classical/onnx";
import { fromPmml, pmmlRefusal, toPmml } from "@/lib/ml/classical/pmml";

const safeName = (name: string): string => name.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "model";

export function ClassicalModelsNote({ projectId, onDeploy }: { projectId: string | null; onDeploy?: (assetId: string, name: string) => void }) {
  const [tick, setTick] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => subscribeProject(() => setTick((t) => t + 1)), []);
  const models = useMemo(() => {
    void tick;
    return projectId ? listClassicalModelAssets(projectId) : [];
  }, [projectId, tick]);

  const save = async (assetId: string, name: string, format: "pmml" | "onnx"): Promise<void> => {
    if (!projectId) return;
    setMessage(null);
    const file = await loadClassicalModelOfAsset(projectId, assetId);
    if (!file) {
      setMessage(`"${name}" has no stored copy to write. Train it again.`);
      return;
    }
    try {
      if (format === "pmml") downloadBlob(new Blob([toPmml(file)], { type: "application/xml" }), `${safeName(name)}.pmml`);
      else downloadBlob(new Blob([toOnnx(file) as BlobPart], { type: "application/octet-stream" }), `${safeName(name)}.onnx`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const bringIn = async (file: File): Promise<void> => {
    if (!projectId) return;
    setMessage(null);
    try {
      const name = file.name.replace(/\.[^.]+$/, "");
      const model = /\.onnx$/i.test(file.name) ? fromOnnx(new Uint8Array(await file.arrayBuffer()), { name }) : await fromPmml(await file.text(), { name });
      const registered = await registerClassicalModel(projectId, model, { metadata: { importedFrom: file.name } });
      setMessage(registered ? `Added "${name}" as a ${model.algorithm.replace(/_/g, " ")} model. It can be explained and scored; its target column is "${model.targetColumn}".` : "The model could not be added to the project.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  if (models.length === 0 && !projectId) return null;
  return (
    <div className="rounded-md border border-dashed border-studio-border p-3 text-xs text-muted-foreground" data-testid="classical-models-note">
      {models.length > 0 && (
        <>
          <p className="font-medium text-foreground">{models.length === 1 ? "1 classical model" : `${models.length} classical models`}</p>
          <p className="mt-1">Deploy one as a web page, or save it as a file other tools read.</p>
          <ul className="mt-1 space-y-1">
            {models.slice(0, 8).map((m) => {
              const pending = loadedHint(m.metadata?.algorithm);
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-2">
                  <span>
                    {m.name} · {String(m.metadata?.algorithm ?? "classical").replace(/_/g, " ")}
                  </span>
                  {onDeploy && (
                    <button type="button" className="rounded border border-primary/50 px-1.5 py-0.5 font-medium text-primary hover:bg-primary/10" onClick={() => onDeploy(m.id, m.name)} aria-label={`Deploy ${m.name}`}>
                      Deploy
                    </button>
                  )}
                  <button type="button" className="rounded border px-1.5 py-0.5 hover:bg-muted" onClick={() => void save(m.id, m.name, "pmml")} title={pending.pmml ?? "Save as a PMML file"} disabled={!!pending.pmml}>
                    PMML
                  </button>
                  <button type="button" className="rounded border px-1.5 py-0.5 hover:bg-muted" onClick={() => void save(m.id, m.name, "onnx")} title={pending.onnx ?? "Save as an ONNX file"} disabled={!!pending.onnx}>
                    ONNX
                  </button>
                </li>
              );
            })}
            {models.length > 8 && <li>and {models.length - 8} more</li>}
          </ul>
        </>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="rounded border px-1.5 py-0.5 hover:bg-muted" onClick={() => input.current?.click()}>
          Bring in a PMML or ONNX model
        </button>
        <input ref={input} type="file" accept=".pmml,.xml,.onnx" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void bringIn(f); }} />
      </div>
      {message && <p className="mt-1 text-foreground">{message}</p>}
    </div>
  );
}

/** Whether a model of this algorithm can be written in each format, from its algorithm alone (the check of the model's columns happens when it is written). */
function loadedHint(algorithm: unknown): { pmml?: string; onnx?: string } {
  const probe = { algorithm, task: "classification", encoding: { mode: "numeric", headers: [] }, model: {} } as never;
  return { pmml: pmmlRefusal(probe) ?? undefined, onnx: onnxRefusal(probe) ?? undefined };
}
