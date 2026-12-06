"use client";

// The build of a deployment whose model is an ONNX file that was brought in. It is the same build as any other (a bundle, checks, a release kept in the project), except for where the model
// runs: the Studio has no ONNX Runtime of its own, so the model is loaded in a sandboxed frame (lib/deploy/onnx/remote.ts), asked the sample questions that become the bundle's tests,
// and then checked there.

import { useEffect, useMemo, useState } from "react";
import type { AppSpec } from "@/lib/deploy/app/spec";
import { buildImportedBundle } from "@/lib/deploy/bundle/importOnnx";
import { loadRuntimeFiles } from "@/lib/deploy/bundle/runtimeFiles";
import { checkResult, runChecks } from "@/lib/deploy/checks/run";
import { openRemoteModel } from "@/lib/deploy/onnx/remote";
import { recordedAnswersFrom } from "@/lib/deploy/native";
import { getDeployment, readOnnxFileBytes, saveRelease, trimReleases, type OnnxDeployment } from "@/lib/deploy/records";
import { getAsset } from "@/lib/project-store";
import { estimateBuildBytes, roomForBuild } from "@/lib/deploy/storage";
import type { ModelSignature, ResolvedSignature } from "@/lib/deploy/signature/types";
import { IDLE_BUILD, NO_VARIANTS, type BuildState } from "./buildState";

const BUILD_DELAY_MS = 600;

export interface OnnxImportInput {
  projectId: string | null;
  deploymentId: string | null;
  onnx: OnnxDeployment | null;
  resolved: ResolvedSignature | null;
  name: string;
  app: AppSpec | null;
  /** Changes to ask for a new build with the same inputs. */
  nonce: number;
  /** The page runs the model on ONNX Runtime's WebGPU build where the visitor's browser has WebGPU. */
  webgpu: boolean;
}

/** The ONNX file's bytes, read once from the project's storage. */
function useOnnxBytes(projectId: string | null, onnx: OnnxDeployment | null): { bytes: Uint8Array | null; error: string | null } {
  const hash = onnx?.hash ?? null;
  const [read, setRead] = useState<{ hash: string; bytes: Uint8Array | null } | null>(null);
  useEffect(() => {
    if (!projectId || !onnx || !hash) return;
    let alive = true;
    void readOnnxFileBytes(projectId, onnx).then(
      (bytes) => alive && setRead({ hash, bytes }),
      () => alive && setRead({ hash, bytes: null }),
    );
    return () => {
      alive = false;
    };
    // The file is the one the hash names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, hash]);
  const mine = read && read.hash === hash ? read : null;
  return { bytes: mine?.bytes ?? null, error: mine && !mine.bytes ? "The ONNX file is no longer in this browser's storage. Bring it in again from the start screen." : null };
}

export function useOnnxImportBuild({ projectId, deploymentId, onnx, resolved, name, app, nonce, webgpu }: OnnxImportInput): { build: BuildState; fileError: string | null } {
  const [built, setBuilt] = useState<{ key: string; state: BuildState } | null>(null);
  const { bytes, error: fileError } = useOnnxBytes(projectId, onnx);
  const signature: ModelSignature | null = resolved?.ready ? resolved.signature : null;

  const signatureKey = signature ? JSON.stringify(signature) : "";
  const appKey = app ? JSON.stringify(app) : "";
  const buildKey = [deploymentId, onnx?.hash, signatureKey, appKey, name, nonce, webgpu].join("|");
  const inputsReady = !!(projectId && deploymentId && onnx && bytes && signature && app);
  const same = !!built && built.key.startsWith(`${deploymentId}|`);
  const build: BuildState = !onnx ? IDLE_BUILD : !inputsReady ? { ...(same ? built.state : IDLE_BUILD), status: resolved && !resolved.ready ? "blocked" : "building", error: null } : built && built.key === buildKey ? built.state : { ...(same ? built.state : IDLE_BUILD), status: "building", error: null };

  const findings = useMemo(() => resolved?.findings ?? [], [resolved]);

  useEffect(() => {
    if (!projectId || !deploymentId || !onnx || !bytes || !signature || !app) return;
    let cancelled = false;
    const done = (state: BuildState) => !cancelled && setBuilt({ key: buildKey, state });
    const run = async () => {
      try {
        const room = await roomForBuild(projectId, estimateBuildBytes(bytes.length));
        if (cancelled) return;
        if (!room.ok) return void done({ status: "refused", bundle: null, report: null, error: null, refused: room });
        const runtime = await loadRuntimeFiles();
        const bundle = await buildImportedBundle({ onnx: { bytes, info: onnx.info }, signature, name, app, runtime, open: (shell) => openRemoteModel(shell), webgpu });
        if (cancelled) return;
        // A file a native run exported itself is also held to what that run's own model answered for its recorded rows (lib/deploy/native.ts).
        const recorded = onnx.runAssetId ? recordedAnswersFrom(getAsset(onnx.runAssetId, projectId)?.metadata ?? null) : null;
        const report = await runChecks({
          bundle,
          load: (shell) => openRemoteModel(shell),
          findings,
          recorded,
          extra: [
            checkResult(
              "onnx",
              "Answers held to the file's own",
              "passed",
              onnx.runAssetId
                ? "The file was exported by the training run itself. Its sample inputs were answered by ONNX Runtime when the file was brought in and hold every copy to those answers; the rows the run's own model answered are checked as well."
                : "The file was made elsewhere, so its sample inputs were answered by ONNX Runtime when it was brought in. They hold every copy to those answers; they do not show that the model is right.",
              false,
            ),
          ],
        });
        if (cancelled) return;
        done({ status: "ready", bundle, report, error: null, refused: null, variants: NO_VARIANTS });
        await saveRelease(projectId, deploymentId, bundle, report, { modelHash: onnx.hash, destination: "build" });
        await trimReleases(projectId, deploymentId, getDeployment(projectId, deploymentId)?.trim);
      } catch (error) {
        done({ status: "error", bundle: null, report: null, error: error instanceof Error ? error.message : String(error), refused: null });
      }
    };
    const timer = setTimeout(run, BUILD_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Only what goes into the build restarts it, which `buildKey` names; the deployment record changes whenever a release is stored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildKey, projectId, !!bytes]);

  return { build, fileError };
}
