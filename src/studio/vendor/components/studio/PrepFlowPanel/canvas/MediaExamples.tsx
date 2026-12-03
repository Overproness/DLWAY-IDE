/* eslint-disable @next/next/no-img-element -- previews use local Blob URLs, with no remote image optimization */
"use client";
import { useEffect, useState } from "react";
import { resolveMediaRef } from "@/lib/dataHub/mediaStore";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
function MediaValue({ value, title }: { value: string; title: string }) {
  const [media, setMedia] = useState<{
    url?: string;
    type?: string;
    error?: string;
    size?: string;
  }>({});
  let samples: number[] | undefined;
  if (value.startsWith("["))
    try {
      const parsed = JSON.parse(value);
      if (
        Array.isArray(parsed) &&
        parsed.length &&
        parsed.every((v) => typeof v === "number")
      )
        samples = parsed;
    } catch {
      /* A text value is still available in the grid. */
    }
  const waveform = !!samples;
  useEffect(() => {
    if (waveform) return;
    let alive = true,
      objectUrl: string | undefined;
    const load = async () => {
      try {
        const blob = value.startsWith("data:")
          ? await (await fetch(value)).blob()
          : await resolveMediaRef(value);
        if (!blob) throw new Error("The media reference could not be loaded.");
        objectUrl = URL.createObjectURL(blob);
        if (alive) setMedia({ url: objectUrl, type: blob.type });
      } catch (e) {
        if (alive)
          setMedia({ error: e instanceof Error ? e.message : String(e) });
      }
    };
    void load();
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [value, waveform]);
  return (
    <figure className="min-w-0 space-y-2">
      <figcaption className="text-[13px] font-medium">{title}</figcaption>
      {samples ? (
        <>
          <svg
            role="img"
            aria-label={`${title}: ${samples.length.toLocaleString()} waveform samples`}
            viewBox="0 0 300 100"
            className="h-24 w-full rounded-lg border bg-background"
          >
            <polyline
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              className="text-primary"
              points={Array.from(
                { length: Math.min(300, samples.length) },
                (_, i) => {
                  const index = Math.floor(
                    (i * samples!.length) / Math.min(300, samples!.length),
                  );
                  return `${(i * 300) / Math.max(1, Math.min(300, samples!.length) - 1)},${50 - 45 * Math.max(-1, Math.min(1, samples![index]))}`;
                },
              ).join(" ")}
            />
          </svg>
          <p className="text-xs text-muted-foreground">
            {samples.length.toLocaleString()} samples · showing the waveform
            shape
          </p>
        </>
      ) : media.url && media.type?.startsWith("image/") ? (
        <>
          <img
            src={media.url}
            alt={`${title} example`}
            className="max-h-36 w-full rounded-lg border object-contain"
            onLoad={(event) => {
              const img = event.currentTarget;
              setMedia((prev) => ({
                ...prev,
                size: `${img.naturalWidth} × ${img.naturalHeight} pixels`,
              }));
            }}
          />
          <p className="text-xs text-muted-foreground">{media.size}</p>
        </>
      ) : media.url && media.type?.startsWith("audio/") ? (
        <audio controls preload="metadata" src={media.url} className="w-full" />
      ) : (
        <p className="rounded-lg border p-3 text-xs text-muted-foreground">
          {media.error ??
            (media.url
              ? "Processed media or tensor · inspect its values and type in the result table."
              : "Loading example…")}
        </p>
      )}
    </figure>
  );
}
export function MediaExamples({
  input,
  output,
  columns,
}: {
  input?: DataFrame;
  output?: DataFrame;
  columns: string[];
}) {
  const candidate =
    input?.columns.find((c) => columns.includes(c.name)) ??
    input?.columns.find((c) => c.type === "mediaRef");
  const first = candidate?.values.find(
    (v) => typeof v === "string" && v.length > 0,
  );
  const after = output?.columns
    .find((c) => c.name === candidate?.name)
    ?.values.find((v) => typeof v === "string" && v.length > 0);
  if (typeof first !== "string") return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <MediaValue key={first} value={first} title="Input example" />
      {typeof after === "string" && (
        <MediaValue key={after} value={after} title="Output example" />
      )}
    </div>
  );
}
