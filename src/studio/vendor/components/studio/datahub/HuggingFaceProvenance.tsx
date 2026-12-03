"use client";

// Top-bar provenance for a Hugging Face dataset: licence, download vs query-in-place, and an
// on-demand "check for updates" that compares the Hub's current commit with the pinned one. It
// never re-imports by itself — a newer commit is reported, and the user adds it as a new version
// from the Hugging Face source.

import { useState } from "react";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { Tag } from "./ui/hub";

type UpdateState = { status: "idle" } | { status: "checking" } | { status: "current" } | { status: "newer"; sha: string } | { status: "error"; message: string };

export function HuggingFaceProvenance({ hfRef }: { hfRef: NonNullable<DatasetVersion["hfRef"]> }) {
  const [update, setUpdate] = useState<UpdateState>({ status: "idle" });

  const check = async () => {
    setUpdate({ status: "checking" });
    try {
      const [{ getDataset }, { getHfToken }] = await Promise.all([import("@/lib/huggingface/hubClient"), import("@/lib/huggingface/token")]);
      const detail = await getDataset(hfRef.repo, { token: await getHfToken() });
      if (!detail.sha || detail.sha === hfRef.revision) setUpdate({ status: "current" });
      else setUpdate({ status: "newer", sha: detail.sha });
    } catch (err) {
      setUpdate({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <span className="ml-1.5 flex items-center gap-1.5">
      <Tag className="px-2 text-foreground/65" title={`huggingface.co/datasets/${hfRef.repo} @ ${hfRef.revision}`}>
        {hfRef.licenseName ?? "Licence not listed"}
      </Tag>
      <Tag tone={hfRef.mode === "live" ? "accent" : "neutral"} title={hfRef.mode === "live" ? "Read over HTTP from the Hub, needs a connection" : "Parquet copied into this browser"}>
        {hfRef.mode === "live" ? "queried in place" : "downloaded"}
      </Tag>
      <button
        type="button"
        disabled={update.status === "checking"}
        onClick={() => void check()}
        title={update.status === "error" ? update.message : update.status === "newer" ? `The Hub is at ${update.sha.slice(0, 7)}. Add it as a new version from Add data → Hugging Face.` : undefined}
        className="font-mono text-[10.5px] text-muted-foreground hover:text-foreground disabled:opacity-60"
      >
        {update.status === "checking"
          ? "checking…"
          : update.status === "current"
            ? "✓ up to date"
            : update.status === "newer"
              ? `newer on the Hub (${update.sha.slice(0, 7)})`
              : update.status === "error"
                ? "check failed"
                : "check for updates"}
      </button>
    </span>
  );
}
