"use client";

// Checks: what was found out about this build, with what to do about each. A failed blocking check stops publishing; a warning does not.
// The numbers (download size, load time, memory, time per prediction) are measured in the preview, on this device.

import { useEffect } from "react";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/lib/deploy/card";
import type { BuiltBundle } from "@/lib/deploy/bundle/build";
import { ORT_APPROX_BYTES, TFJS_APPROX_BYTES, visitorBytes } from "@/lib/deploy/checks/review";
import { isHubBundle } from "@/lib/deploy/hub/bundle";
import type { CheckResult } from "@/lib/deploy/checks/run";
import type { BackendMeasurement } from "@/lib/deploy/runtime/measure";
import { HubButton, StatBox } from "../datahub/ui/hub";
import { Card } from "../research/kit";
import { Review, Row, ms } from "./checkParts";
import { HubChecksTab } from "./HubChecksTab";
import { Caption } from "./ui";
import type { DeploymentController } from "./useDeployment";

function best(measured: BackendMeasurement[] | null): BackendMeasurement | null {
  return measured?.find((m) => m.ok && m.backend === "webgl") ?? measured?.find((m) => m.ok) ?? null;
}


export function ChecksTab({ controller }: { controller: DeploymentController }) {
  if (controller.build.bundle && isHubBundle(controller.build.bundle)) return <HubChecksTab controller={controller} />;
  return <TrainedChecks controller={controller} />;
}

function TrainedChecks({ controller }: { controller: DeploymentController }) {
  const { build, frame, review } = controller;
  const small = build.bundle ? build.bundle.manifest.files.filter((f) => f.path.endsWith(".bin")).reduce((n, f) => n + f.size, 0) < 4 * 1024 * 1024 : false;
  // A small model is measured as soon as the preview has it; a large one is measured on request, since it loads the model again for each back end.
  useEffect(() => {
    if (frame.loaded && !frame.measured && small) void controller.measure();
  }, [frame.loaded, frame.measured, small, controller]);

  if (build.status === "building" && !build.report) return <p className="py-6 text-[12.5px] text-muted-foreground">Building and checking…</p>;
  if (!build.report || !build.bundle) {
    return <p className="py-6 text-[12.5px] text-muted-foreground">{build.status === "blocked" ? "Nothing can be checked until the model's inputs and outputs are known: see the first section." : build.status === "refused" ? "Nothing was built: there is no room for it in this browser." : (build.error ?? "Nothing is built yet.")}</p>;
  }

  const main = best(frame.measured);
  const frameStatus: CheckResult["status"] | "waiting" = frame.error ? "failed" : !frame.loaded ? "waiting" : !frame.tests ? "waiting" : frame.tests.skipped ? "skipped" : frame.tests.failures.length > 0 ? "failed" : "passed";
  const frameDetail = frame.error
    ? frame.error
    : !frame.loaded
      ? "Loading the model in the preview…"
      : !frame.tests
        ? "Running the bundle's sample inputs in the preview…"
        : frame.tests.skipped
          ? "The bundle carries no sample inputs."
          : frame.tests.failures.length > 0
            ? `${frame.tests.failures.length} of ${frame.tests.total} sample inputs gave different answers in the preview (${frame.backend}). First: “${frame.tests.failures[0].label}”.`
            : `All ${frame.tests.total} sample inputs gave the Studio's answers in the preview, on ${frame.backend}.`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <p className="flex-1 text-[12.5px] text-muted-foreground">{build.report.ok ? build.report.summary : `Publishing is blocked: ${build.report.summary}`}</p>
        <HubButton variant="outline" size="sm" onClick={controller.rebuild}>
          Run again
        </HubButton>
      </div>
      <Card className="px-4">
        <ul>
          {build.report.results.map((result) => (
            <Row key={result.id} status={result.status} title={result.label} detail={result.message} />
          ))}
          <Row status={frameStatus} title="Runs in the preview" detail={frameDetail} />
        </ul>
      </Card>

      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <Caption className="flex-1">Measured on this device</Caption>
          <HubButton variant="outline" size="sm" disabled={!frame.loaded} onClick={() => void controller.measure()}>
            {frame.measured ? "Measure again" : "Measure"}
          </HubButton>
        </div>
        <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
          <StatBox label="Download" value={formatBytes(visitorBytes(build.bundle as BuiltBundle))} />
          <StatBox label="Load time" value={main ? ms(main.loadMs) : "—"} />
          <StatBox label="Memory" value={main ? formatBytes(main.memoryBytes) : "—"} />
          <StatBox label="Per prediction" value={main ? ms(main.medianMs) : "—"} />
        </div>
        <p className="text-[11.5px] text-muted-foreground">
          The download is the page, the runtime and the model.{" "}
          {(build.bundle as BuiltBundle).manifest.runtime.backend === "onnx"
            ? `ONNX Runtime Web (${formatBytes(ORT_APPROX_BYTES)}, mostly its engine) comes from a CDN, and the browser keeps it.`
            : `TensorFlow.js (${formatBytes(TFJS_APPROX_BYTES)}) comes from a CDN, and the browser keeps it.`}
          {main ? ` Numbers are for ${main.backend}.` : frame.loaded && !small ? " This model is large, so it is measured when you ask." : ""}
        </p>
        {frame.measured && frame.measured.length > 1 && (
          <table className="w-full text-[12px]">
            <thead>
              <tr className="text-left">
                {["Back end", "Load", "First prediction", "Typical prediction", "Memory"].map((h) => (
                  <th key={h} scope="col" className="pb-1 pr-3 font-normal">
                    <Caption>{h}</Caption>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {frame.measured.map((m) => (
                <tr key={m.backend} className={cn("border-t border-border/70", !m.ok && "text-muted-foreground")}>
                  <th scope="row" className="py-1.5 pr-3 text-left font-mono text-[11.5px] font-normal">{m.backend}</th>
                  {m.ok ? (
                    <>
                      <td className="py-1.5 pr-3 font-mono">{ms(m.loadMs)}</td>
                      <td className="py-1.5 pr-3 font-mono">{ms(m.firstMs)}</td>
                      <td className="py-1.5 pr-3 font-mono">{ms(m.medianMs)}</td>
                      <td className="py-1.5 font-mono">{formatBytes(m.memoryBytes)}</td>
                    </>
                  ) : (
                    <td colSpan={4} className="py-1.5">{m.error}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {review.length > 0 && (
        <div className="space-y-2">
          <Caption>Worth knowing before it goes public</Caption>
          {review.map((item) => (
            <Review key={item.id} item={item} onFix={(it) => it.fix && controller.setTab(it.fix.tab)} />
          ))}
        </div>
      )}
    </div>
  );
}
