"use client";
// "Read the text with OCR" on a dataset (OCR plan P4): shown for a PDF with scanned pages and for pictures. Reading is a background job on this device, so leaving the dataset does not
// stop it; a PDF gets a new version, pictures a new text dataset. The languages are the ones chosen in Settings → Research.

import { useEffect, useMemo, useState } from "react";
import { useJobStore } from "@/lib/jobs/jobStore";
import { cancelJob } from "@/lib/jobs/runner";
import type { Job } from "@/lib/jobs/types";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import type { OcrOffer } from "@/lib/dataHub/documentOcr";
import { Callout, HubButton } from "./ui/hub";
import { plural } from "./ui/format";

type Done = { kind?: "pdf" | "pictures"; read?: number; failed?: string[]; meanConfidence?: number; newDatasetName?: string };

function resultText(result: Done): string {
  const confidence = `(mean confidence ${Math.round(result.meanConfidence ?? 0)}%)`;
  const missed = result.failed?.length ? ` Not read: ${result.failed.join(", ")}.` : "";
  return result.kind === "pdf"
    ? `Read ${plural(result.read ?? 0, "page")} ${confidence} into a new version. Check numbers against the PDF.${missed}`
    : `Read ${plural(result.read ?? 0, "picture")} ${confidence} into the new dataset “${result.newDatasetName}”.${missed}`;
}

// The job started from this screen for each dataset, kept while the page is open: "You can leave this dataset; it keeps going", so coming back
// shows how it went instead of offering to read it again (which made a second text dataset). A run from before the page was loaded is not announced.
const startedHere = new Map<string, string>();

export function DatasetOcrBanner({ projectId, datasetId, version, className }: { projectId: string; datasetId: string; version: DatasetVersion; className?: string }) {
  const [offer, setOffer] = useState<{ versionId: string; offer: OcrOffer } | null>(null);
  // the job of this dataset started from this page, so an old run's result is not announced again later
  const [, setStarted] = useState(0);
  const startedId = startedHere.get(datasetId) ?? null;
  const jobs = useJobStore((s) => s.jobs);
  const job: Job | undefined = useMemo(() => {
    const mine = Object.values(jobs).filter((j) => j.projectId === projectId && j.kind === "ocr" && (j.input as { module?: string; datasetId?: string })?.module === "datahub" && (j.input as { datasetId?: string }).datasetId === datasetId);
    return mine.find((j) => j.state === "queued" || j.state === "running") ?? mine.find((j) => j.id === startedId);
  }, [jobs, projectId, datasetId, startedId]);

  useEffect(() => {
    let stopped = false;
    // the OCR code (and PDF.js) is only fetched where a dataset could use it
    void import("@/lib/dataHub/documentOcr")
      .then((ocr) => ocr.ocrOffer(projectId, version))
      .then((found) => !stopped && setOffer({ versionId: version.id, offer: found }))
      .catch(() => !stopped && setOffer({ versionId: version.id, offer: null }));
    return () => {
      stopped = true;
    };
  }, [projectId, version]);

  const current = offer?.versionId === version.id ? offer.offer : null;

  const start = async () => {
    if (!current) return;
    const ocr = await import("@/lib/dataHub/documentOcr");
    const { datasets } = (await import("@/lib/dataHub/store/datasetStore")).useDatasetStore.getState();
    startedHere.set(datasetId, ocr.enqueueDatasetOcr(projectId, datasetId, current.kind, datasets[datasetId]?.name ?? "dataset").id);
    setStarted((n) => n + 1);
  };

  if (job && (job.state === "queued" || job.state === "running")) {
    return (
      <Callout tone="accent" className={className} actions={<HubButton variant="outline" size="sm" onClick={() => cancelJob(job.id)}>Cancel</HubButton>}>
        Reading with OCR on this device… {job.progress.total ? `${job.progress.done} of ${job.progress.total}` : "starting"}. You can leave this dataset; it keeps going.
      </Callout>
    );
  }
  if (job?.state === "done") return <Callout tone="success" className={className}>{resultText(job.resultRefs as Done)}</Callout>;
  if (!current) return null;
  return (
    <Callout tone="warn" className={className} actions={<HubButton variant="outline" size="sm" onClick={() => void start()}>{current.kind === "pdf" ? "Read them with OCR" : "Read with OCR"}</HubButton>}>
      {job?.state === "failed"
        ? job.error?.message ?? "OCR failed."
        : current.kind === "pdf"
          ? `${plural(current.pages, "page")} of this PDF ${current.pages === 1 ? "is a scan" : "are scans"} without usable text.`
          : `Read the words in ${current.count === 1 ? "this picture" : `${current.count.toLocaleString()} pictures`} into a text table, on this device.`}
    </Callout>
  );
}
