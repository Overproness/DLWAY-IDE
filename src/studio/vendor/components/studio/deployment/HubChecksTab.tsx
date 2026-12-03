"use client";

// Checks for a Hugging Face model: what could be known without running it (from the Hub's facts), and what running it on this device showed. The model is not loaded until it has to be:
// a large one is loaded when the person asks, since that downloads it.

import { useState } from "react";
import { formatBytes } from "@/lib/deploy/card";
import { isHubBundle } from "@/lib/deploy/hub/bundle";
import type { CheckResult } from "@/lib/deploy/checks/run";
import { Callout, HubButton, StatBox } from "../datahub/ui/hub";
import { Card } from "../research/kit";
import { Review, Row, ms } from "./checkParts";
import { Caption } from "./ui";
import type { DeploymentController } from "./useDeployment";

export function HubChecksTab({ controller }: { controller: DeploymentController }) {
  const { build, frame, review, hub } = controller;
  const [running, setRunning] = useState(false);
  const bundle = build.bundle && isHubBundle(build.bundle) ? build.bundle : null;

  if (build.status === "building" && !build.report) return <p className="py-6 text-[12.5px] text-muted-foreground">{hub?.copying ? `Copying the model's files into the page: ${formatBytes(hub.copying.done)} of ${formatBytes(hub.copying.total)}…` : "Building and checking…"}</p>;
  if (!build.report || !bundle) {
    return <p className="py-6 text-[12.5px] text-muted-foreground">{build.status === "refused" ? "Nothing was built: there is no room for it in this browser." : (build.error ?? "Nothing is built yet.")}</p>;
  }

  const first = bundle.manifest.download.bytes;
  const test = frame.selfTest;
  const ran: CheckResult["status"] | "waiting" = running ? "waiting" : frame.error ? "failed" : test ? (test.ok ? "passed" : "failed") : "skipped";
  const detail = running
    ? "Loading the model in the preview and asking it a question…"
    : frame.error
      ? frame.error
      : test
        ? test.ok
          ? `It answered in ${ms(test.ms)} on ${test.device === "webgpu" ? "WebGPU" : "WebAssembly"}: ${test.summary}. The question was one the page made up; try your own in the preview.`
          : `It did not answer: ${test.error ?? "no reason was given"}.`
        : first !== null
          ? `Not run yet. Running it loads the model, which downloads about ${formatBytes(first)}.`
          : "Not run yet. Running it loads the model.";
  const run = async () => {
    setRunning(true);
    try {
      await controller.runSelfTest();
    } finally {
      setRunning(false);
    }
  };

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
          <Row status={ran} title="Runs in the preview" detail={detail} />
        </ul>
        <div className="flex items-center gap-2 border-t border-border/70 py-3">
          <HubButton variant="outline" size="sm" busy={running} disabled={running || !controller.previewApi.current} onClick={() => void run()}>
            {test ? "Ask it again" : "Run the model in the preview"}
          </HubButton>
          <span className="text-[11.5px] text-muted-foreground">What the model does depends on the device: the numbers below are this one&apos;s.</span>
        </div>
      </Card>

      <div className="space-y-2">
        <Caption>Measured on this device</Caption>
        <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
          <StatBox label="First visit" value={first === null ? "unknown" : formatBytes(first)} />
          <StatBox label="Load time" value={frame.loadMs !== null && frame.loaded ? ms(frame.loadMs) : "—"} />
          <StatBox label="Runs on" value={frame.loaded ? (frame.backend === "webgpu" ? "WebGPU" : "WebAssembly") : "—"} />
          <StatBox label="Per answer" value={test?.ok ? ms(test.ms) : "—"} />
        </div>
        <p className="text-[11.5px] text-muted-foreground">The first visit is the model&apos;s files, which the browser keeps afterwards, and the page and the worker that runs it. transformers.js is fetched from a CDN. The preview has no browser cache, so its load time is always a first visit.</p>
      </div>

      {review.length > 0 && (
        <div className="space-y-2">
          <Caption>Worth knowing before it goes public</Caption>
          {review.map((item) => (
            <Review key={item.id} item={item} onFix={(it) => it.fix && controller.setTab(it.fix.tab)} />
          ))}
        </div>
      )}
      {hub?.facts.error && <Callout tone="neutral">{hub.facts.error}</Callout>}
    </div>
  );
}
