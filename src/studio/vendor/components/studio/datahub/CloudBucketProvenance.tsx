"use client";

// Top-bar provenance for a dataset that came from a cloud bucket: which store, bucket and folder, downloaded or read in place, and an on-demand "check for updates" that lists the bucket
// again and compares it with what this version recorded (lib/objectStore/updates.ts). When something changed it offers to pull it as the next version, which downloads only what changed.
// Nothing polls; nothing is pulled without the person asking.

import { useSyncExternalStore } from "react";
import type { BucketRef } from "@/lib/dataHub/model/types";
import { enqueueJobAndAwait } from "@/lib/jobs/enqueueAndAwait";
import { getActiveProject } from "@/lib/project-store";
import type { BucketDiff, PullInput } from "@/lib/objectStore/updates";
import { Tag } from "./ui/hub";
import { formatBytes } from "./ui/format";

type State =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "checked"; diff: BucketDiff; text: string; changes: boolean }
  | { status: "pulling" }
  | { status: "pulled"; text: string }
  | { status: "error"; message: string };

const STORE: Record<BucketRef["provider"], string> = { s3: "S3", azure: "Azure", gcs: "Google" };

/**
 * What the last check or pull of each dataset found. A pull makes a new version, and the screen around the chip is drawn again for it, so the chip's own state would be lost with the
 * answer the person is waiting for (seen in the Studio on 30 Nov 2026); kept here, by dataset, for as long as the page is open.
 */
const remembered = new Map<string, State>();
const listeners = new Set<() => void>();
const IDLE: State = { status: "idle" };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function CloudBucketProvenance({ datasetId, versionId, bucketRef, compact = false }: { datasetId: string; versionId: string; bucketRef: BucketRef; compact?: boolean }) {
  // the chip drawn for the new version hears the answer the one that started the pull receives
  const state = useSyncExternalStore(subscribe, () => remembered.get(datasetId) ?? IDLE, () => IDLE);
  const setState = (next: State) => {
    remembered.set(datasetId, next);
    listeners.forEach((listener) => listener());
  };
  const store = bucketRef.endpoint === "https://storage.googleapis.com" ? "Google" : STORE[bucketRef.provider];
  const where = `${bucketRef.bucket}${bucketRef.prefix ? `/${bucketRef.prefix.replace(/\/$/, "")}` : ""}`;

  const check = async () => {
    setState({ status: "checking" });
    try {
      const { checkBucket, describeDiff, hasChanges } = await import("@/lib/objectStore/updates");
      const diff = await checkBucket(bucketRef);
      setState({ status: "checked", diff, text: describeDiff(diff), changes: hasChanges(diff) });
    } catch (err) {
      setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  const pull = async () => {
    setState({ status: "pulling" });
    const input: PullInput = { bucketPull: true, datasetId, versionId };
    const job = await enqueueJobAndAwait({ projectId: getActiveProject()?.id ?? "", kind: "import", title: `Pull from ${bucketRef.bucket}`, input });
    if (job.state === "done") {
      const { useDatasetStore } = await import("@/lib/dataHub/store/datasetStore");
      const store = useDatasetStore.getState();
      const now = store.versions[store.datasets[datasetId]?.currentVersionId ?? ""];
      setState({ status: "pulled", text: now ? `Pulled as v${now.versionNumber}.` : "Pulled as a new version." });
    }
    else setState({ status: "error", message: (typeof job.error === "string" ? job.error : job.error?.message) ?? "The pull did not finish. The Jobs screen has the details." });
  };

  return (
    <span className="ml-1.5 flex items-center gap-1.5">
      <Tag className="px-2 text-foreground/65" title={`${bucketRef.connectionName} · ${store} · ${where}. Imported ${new Date(bucketRef.importedAt).toLocaleString()}.`}>
        {store} · {where}
      </Tag>
      {!compact && (
        <Tag tone={bucketRef.mode === "live" ? "accent" : "neutral"} title={bucketRef.mode === "live" ? "Read from the bucket when it is queried; needs a connection" : "Copied into this browser"}>
          {bucketRef.mode === "live" ? "queried in place" : "downloaded"}
        </Tag>
      )}
      {state.status === "checked" && state.changes ? (
        <span className="flex items-center gap-1.5 font-mono text-[10.5px]">
          <span className="text-hub-warn" title={state.diff.removed.length ? `Removed: ${state.diff.removed.slice(0, 5).map((o) => o.path).join(", ")}${state.diff.removed.length > 5 ? "…" : ""}` : undefined}>
            {state.text}
          </span>
          {bucketRef.mode === "import" && (
            <button type="button" onClick={() => void pull()} className="font-semibold text-primary hover:underline" title="Makes the next version of this dataset; files that did not change are not downloaded again">
              Pull {state.diff.bytesToFetch > 0 ? formatBytes(state.diff.bytesToFetch) : "changes"} →
            </button>
          )}
        </span>
      ) : (
        <button
          type="button"
          disabled={state.status === "checking" || state.status === "pulling"}
          onClick={() => void check()}
          title={state.status === "error" ? state.message : undefined}
          className="font-mono text-[10.5px] text-muted-foreground hover:text-foreground disabled:opacity-60"
        >
          {state.status === "checking"
            ? "checking…"
            : state.status === "pulling"
              ? "pulling…"
              : state.status === "checked"
                ? "✓ up to date"
                : state.status === "pulled"
                  ? `✓ ${state.text}`
                  : state.status === "error"
                    ? "check failed"
                    : "check for updates"}
        </button>
      )}
    </span>
  );
}
