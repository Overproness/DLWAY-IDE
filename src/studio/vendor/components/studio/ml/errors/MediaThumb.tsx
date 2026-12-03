"use client";

// A small picture of the file a row names in its `media_ref` column (a picture dataset's table), so a hardest row or a slice's rows can be looked at, not only read.
// The file is read from this project's store when the thumbnail is shown and let go when it goes; a file that is not a picture, or is gone, shows its name instead.

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

export function MediaThumb({ mediaRef, name, size = 56, className }: { mediaRef: string; name?: string; size?: number; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    void import("@/lib/dataHub/mediaStore")
      .then(({ resolveMediaRef }) => resolveMediaRef(mediaRef))
      .then((blob) => {
        if (!alive) return;
        if (!blob) return setFailed(true);
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [mediaRef]);
  const box = { width: size, height: size };
  if (failed || !url) {
    return (
      <span style={box} className={cn("grid shrink-0 place-items-center overflow-hidden rounded border border-border bg-muted/40 px-0.5 text-center text-[9px] leading-tight text-muted-foreground", className)} title={name}>
        {failed ? (name ?? "no file") : ""}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a blob: URL of the project's own file; next/image cannot load it
    <img src={url} alt={name ?? "The row's picture"} title={name} style={box} className={cn("shrink-0 rounded border border-border object-cover", className)} onError={() => setFailed(true)} />
  );
}

/** The `media_ref` of a row, when the dataset is a table of files. */
export function mediaRefOf(row: Record<string, unknown> | null | undefined): string | null {
  const ref = row?.media_ref;
  return typeof ref === "string" && ref !== "" ? ref : null;
}
