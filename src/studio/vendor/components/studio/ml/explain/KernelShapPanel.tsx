"use client";
// Python `shap` on a connected Jupyter kernel, for a scikit-learn model that lives in that kernel. Shown only while a kernel is connected. The person looks in the kernel, picks the
// fitted model and the table it reads, and runs; the values come back and are shown in the same views as the ones DLWAY works out itself (lib/ml/explain/pythonShap.ts).

import { useState } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { selectJobsForProject, useJobStore } from "@/lib/jobs/jobStore";
import { awaitJob, cancelJobById } from "@/lib/jobs/enqueueAndAwait";
import { enqueueLiveJob } from "@/lib/jobs/liveWork";
import { connectionLabel } from "@/lib/runtime/jupyter/connection";
import { useRemoteRuntimeStore } from "@/lib/runtime/remoteRuntimeStore";
import { remoteKernelSession } from "@/lib/ml/tune/remoteKernelSession";
import { explainWithPythonShap, listKernelObjects, type KernelObjects } from "@/lib/ml/explain/pythonShap";
import { SHAP_PRESETS, type ShapExplanation, type ShapPreset } from "@/lib/ml/explain/types";
import { HubButton } from "../../datahub/ui/hub";

const selectClass = "h-7 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs";
const labelClass = "flex min-w-0 flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground";

export function KernelShapPanel({ projectId, preset, onExplained }: { projectId: string; preset: ShapPreset; onExplained: (explanation: ShapExplanation, label: string) => void }) {
  const kernel = useRemoteRuntimeStore((s) => (s.config && s.kernel && s.status === "ready" ? connectionLabel(s.config) : null));
  const activeJob = useJobStore(
    useShallow((s) => selectJobsForProject(s, projectId).find((j) => j.kind === "explain" && (j.state === "running" || j.state === "queued") && (j.input as { what?: string } | undefined)?.what === "python") ?? null),
  );
  const [found, setFound] = useState<KernelObjects | null>(null);
  const [looking, setLooking] = useState(false);
  const [model, setModel] = useState("");
  const [frame, setFrame] = useState("");
  const [leaveOut, setLeaveOut] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!kernel) return null;
  const chosenModel = found?.models.find((m) => m.name === model) ?? found?.models[0];
  const chosenFrame = found?.frames.find((f) => f.name === frame) ?? found?.frames[0];
  const remembers = !!chosenModel?.features?.length;

  const look = async () => {
    setLooking(true);
    setError(null);
    const session = remoteKernelSession();
    try {
      await session.start();
      setFound(await listKernelObjects(session));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      session.terminate();
      setLooking(false);
    }
  };

  const run = () => {
    if (!chosenModel || !chosenFrame) return;
    setError(null);
    const { rows, background } = SHAP_PRESETS[preset];
    const job = enqueueLiveJob({
      projectId,
      kind: "explain",
      title: `Python shap · ${chosenModel.name} on ${kernel}`,
      input: { what: "python", model: chosenModel.name, frame: chosenFrame.name },
      run: async (ctx) => {
        const session = remoteKernelSession();
        try {
          ctx.report({ unit: "steps", done: 0, stage: "Starting…" });
          await session.start(ctx.signal);
          const explanation = await explainWithPythonShap(
            session,
            { model: chosenModel.name, frame: chosenFrame.name, leaveOut: remembers ? undefined : leaveOut.trim() || undefined, rows, background, positiveClass: undefined, seed: 1, signal: ctx.signal },
            (stage) => ctx.report({ unit: "steps", done: 0, stage }),
          );
          onExplained(explanation, `${chosenModel.name} (${chosenModel.type}) on ${kernel}`);
          toast.success("Explained with the Python shap library.", { description: "Shown here; not kept with the project." });
          return { model: chosenModel.name };
        } finally {
          session.terminate();
        }
      },
    });
    void awaitJob(job.id).then((finished) => {
      if (finished.state === "failed") setError(finished.error?.message ?? "The kernel could not explain the model.");
      else if (finished.state === "cancelled") setError("Stopped.");
    });
  };

  return (
    <section aria-label="Python shap on the connected kernel" className="space-y-2 rounded-md border border-dashed p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-semibold">Python shap on the connected kernel</h3>
        <span className="text-[10.5px] text-muted-foreground">{kernel}</span>
        <HubButton variant="outline" size="sm" busy={looking} disabled={looking || !!activeJob} onClick={() => void look()}>
          {found ? "Look again" : "Look in the kernel"}
        </HubButton>
      </div>
      <p className="text-[10.5px] leading-snug text-muted-foreground">
        For a scikit-learn model you trained in the kernel. DLWAY asks the kernel&apos;s <code>shap</code> library to explain it (installing the library there if it is missing) and shows the values here. Rows and background rows follow the Detail setting.
      </p>
      {found && found.models.length === 0 && <p className="text-[11px] text-hub-warn">The kernel has no fitted scikit-learn model among its variables.</p>}
      {found && found.models.length > 0 && found.frames.length === 0 && <p className="text-[11px] text-hub-warn">The kernel has no pandas table to explain the model on.</p>}
      {found && found.models.length > 0 && found.frames.length > 0 && (
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2.5">
          <label className={`${labelClass} w-56`}>
            Model
            <select className={selectClass} value={chosenModel?.name ?? ""} onChange={(e) => setModel(e.target.value)} aria-label="Model in the kernel">
              {found.models.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name} · {m.type}
                </option>
              ))}
            </select>
          </label>
          <label className={`${labelClass} w-56`}>
            Table of its features
            <select className={selectClass} value={chosenFrame?.name ?? ""} onChange={(e) => setFrame(e.target.value)} aria-label="Table in the kernel">
              {found.frames.map((f) => (
                <option key={f.name} value={f.name}>
                  {f.name} · {f.rows.toLocaleString()} rows
                </option>
              ))}
            </select>
          </label>
          {!remembers && (
            <label className={`${labelClass} w-44`} title="This model does not remember the columns it was fitted on, so say which column of the table to leave out (the one it predicts).">
              Column to leave out
              <input className={selectClass} value={leaveOut} onChange={(e) => setLeaveOut(e.target.value)} placeholder="the target, if in the table" aria-label="Column to leave out" />
            </label>
          )}
          <div className="flex gap-2">
            <HubButton variant="gradient" size="sm" disabled={!!activeJob} busy={!!activeJob} onClick={run}>
              Explain with Python shap
            </HubButton>
            {activeJob && (
              <HubButton variant="danger" size="sm" onClick={() => cancelJobById(activeJob.id)}>
                Stop
              </HubButton>
            )}
          </div>
        </div>
      )}
      {activeJob && <p className="text-[10.5px] text-muted-foreground">{activeJob.progress.stage ?? "Working on the kernel…"} It runs in the job centre.</p>}
      {found && found.shapVersion === null && !activeJob && <p className="text-[10.5px] text-muted-foreground">The shap library is not installed on this kernel yet; it is installed when you run this.</p>}
      {error && (
        <p role="alert" className="text-[11px] text-hub-danger">
          {error}
        </p>
      )}
    </section>
  );
}
