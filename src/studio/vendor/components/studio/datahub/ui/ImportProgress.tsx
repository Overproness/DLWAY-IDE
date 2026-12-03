"use client";

// What an import in the Add data screen shows while it works, and how it is slowed or stopped:
//   • ImportProgressLine: the live line of a background job (the phase, "1,240 of 25,000 files", a bar), read from the job store;
//   • ImportPaceControls: the person's two throttles (how fast a download may go, and a gentle pace for unpacking and reading), kept in this browser.

import { useSyncExternalStore } from "react";
import { useJobStore } from "@/lib/jobs/jobStore";
import { DOWNLOAD_LIMIT_CHOICES, getDownloadLimit, getImportPace, setDownloadLimit, setImportPace, subscribeImportPace, type ImportPace } from "@/lib/net/importPace";
import { cn } from "@/lib/utils";
import { formatBytes } from "./format";
import { hubSelectClass } from "./hub";

/** The progress of one job, or of a download that is not a job (pass `bytes`). With neither a bar nor a count it is a moving bar. */
export function ImportProgressLine({ jobId, bytes, className }: { jobId?: string; bytes?: { done: number; total?: number; label?: string }; className?: string }) {
  const progress = useJobStore((state) => (jobId ? state.jobs[jobId]?.progress : undefined));
  let pct: number | undefined;
  let text = "";
  if (bytes) {
    pct = bytes.total ? Math.min(100, (bytes.done / bytes.total) * 100) : undefined;
    text = `${bytes.label ?? "Downloading"} · ${bytes.total ? `${formatBytes(bytes.done)} of ${formatBytes(bytes.total)}` : formatBytes(bytes.done)}`;
  } else if (progress) {
    pct = progress.pct;
    const count = progress.total !== undefined && progress.unit !== "bytes" ? `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} ${progress.unit}` : "";
    text = [progress.stage, count].filter(Boolean).join(" · ");
  }
  return (
    <span className={cn("block", className)}>
      <span className="relative mt-0.5 block h-[3px] overflow-hidden rounded-full bg-foreground/[0.07]">
        {pct === undefined ? (
          <span className="hub-gradient absolute inset-y-0 w-1/3 animate-[hub-indeterminate_1.3s_ease-in-out_infinite] rounded-full" />
        ) : (
          <span className="hub-gradient absolute inset-y-0 left-0 rounded-full transition-[width]" style={{ width: `${Math.max(2, pct)}%` }} />
        )}
      </span>
      {text && <span className="mt-1 block truncate text-[11px] text-muted-foreground">{text}</span>}
    </span>
  );
}

function useLimit(): number | null {
  const raw = useSyncExternalStore(subscribeImportPace, () => String(getDownloadLimit() ?? ""), () => "");
  return raw === "" ? null : Number(raw);
}
function usePace(): ImportPace {
  return useSyncExternalStore(subscribeImportPace, getImportPace, () => "normal" as ImportPace);
}

/** The two throttles. `compact` is one line, for under an import; the Data saver card shows it with its own words. */
export function ImportPaceControls({ compact = false, className }: { compact?: boolean; className?: string }) {
  const limit = useLimit();
  const pace = usePace();
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] text-muted-foreground", className)}>
      <label className="flex items-center gap-1.5">
        <span>{compact ? "Download speed" : "Limit download speed to"}</span>
        <select
          aria-label="Download speed limit"
          className={hubSelectClass}
          value={String(limit ?? "")}
          onChange={(event) => setDownloadLimit(event.target.value === "" ? null : Number(event.target.value))}
        >
          {DOWNLOAD_LIMIT_CHOICES.map((choice) => (
            <option key={choice.label} value={String(choice.value ?? "")}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1.5">
        <input type="checkbox" aria-label="Gentle import" checked={pace === "gentle"} onChange={(event) => setImportPace(event.target.checked ? "gentle" : "normal")} />
        <span>Gentle import{compact ? "" : " (slower, keeps the page responsive while files are unpacked and read)"}</span>
      </label>
    </div>
  );
}
