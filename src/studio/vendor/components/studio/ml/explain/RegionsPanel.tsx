"use client";
// Explain for a head on a picture encoder. A table model is explained on the rows of a dataset; this one reads a single picture, so the person chooses one (a file, or a
// picture from the open dataset) and sees which regions of it moved the answer, by covering each in turn (lib/ml/explain/regions.ts). Nothing is saved: it is quick to make again.

import { useEffect, useMemo, useRef, useState } from "react";
import { describePictureHead, explainPictureOfModel } from "@/lib/ml/explain/pictureHead";
import { DEFAULT_GRID, GRID_SIZES, PATCH, readingCount, regionName, strongestRegions, type RegionExplanation } from "@/lib/ml/explain/regions";
import { formatNumber } from "@/lib/ml/explain/answers";
import { HubButton } from "../../datahub/ui/hub";
import type { ExplainData } from "@/lib/ml/explain/run";

const UP = "var(--viz-2)";
const DOWN = "var(--viz-1)";
const selectClass = "h-7 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs";
const labelClass = "flex min-w-0 flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground";

const percent = (v: number): string => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)} pts`;
const chance = (v: number): string => `${(v * 100).toFixed(1)}%`;

/** How strongly a region is marked: its effect against the largest effect in the picture, from 0 to 1. */
function strength(effect: number, largest: number): number {
  return largest > 0 ? Math.min(1, Math.abs(effect) / largest) : 0;
}

interface Chosen {
  file: Blob;
  /** An address made for the file, to show it from; let go of when another is chosen or the panel is left. */
  url: string;
  /** What to call it: the file's name, or where in the data it came from. */
  name: string;
  /** The class the data gives it, when it came from the data. */
  truth: string | null;
}

export function RegionsPanel({ projectId, modelId, dataset }: { projectId: string; modelId: string; dataset: (ExplainData & { name?: string }) | null }) {
  const info = useMemo(() => {
    try {
      return { ok: true as const, ...describePictureHead(projectId, modelId) };
    } catch (err) {
      return { ok: false as const, message: err instanceof Error ? err.message : String(err) };
    }
  }, [projectId, modelId]);

  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [grid, setGrid] = useState<number>(DEFAULT_GRID);
  const [positive, setPositive] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RegionExplanation | null>(null);
  const cursor = useRef(0);
  const abort = useRef<AbortController | null>(null);

  // The address made for a picture's file is let go of when another is chosen or the panel is left.
  useEffect(() => {
    if (!chosen) return;
    return () => URL.revokeObjectURL(chosen.url);
  }, [chosen]);
  useEffect(() => () => abort.current?.abort(), []);

  if (!info.ok) return <p role="alert" className="text-[11px] text-hub-danger">{info.message}</p>;

  const choose = (picked: Omit<Chosen, "url">) => {
    setChosen({ ...picked, url: URL.createObjectURL(picked.file) });
    setResult(null);
    setError(null);
  };

  // A picture from the open dataset: the table of pictures the head was tuned on names each file in the column it recorded (media_ref).
  const column = dataset ? [info.inputColumn, "media_ref"].find((name): name is string => !!name && dataset.headers.includes(name)) ?? null : null;
  const pickSample = async () => {
    if (!dataset || !column) return;
    setError(null);
    const { resolveMediaRef } = await import("@/lib/dataHub/mediaStore");
    const records = dataset.records;
    for (let step = 0; step < records.length; step++) {
      const at = (cursor.current + step) % records.length;
      const record = records[at];
      const ref = typeof record?.[column] === "string" ? (record[column] as string) : "";
      const file = ref ? await resolveMediaRef(ref).catch(() => null) : null;
      if (!file) continue;
      cursor.current = at + 1;
      const name = String(record["file_name"] ?? ref);
      const truth = info.targetColumn && dataset.headers.includes(info.targetColumn) && record[info.targetColumn] != null ? String(record[info.targetColumn]) : null;
      choose({ file, name, truth });
      return;
    }
    setError(`No picture named in “${column}” of the open dataset could be read: their files are not in this browser's storage.`);
  };

  const run = async () => {
    if (!chosen) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setError(null);
    setStatus("Starting…");
    try {
      setResult(await explainPictureOfModel({ projectId, modelAssetId: modelId, picture: chosen.file, grid, positiveClass: positive || undefined, signal: controller.signal, onStatus: setStatus }));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (abort.current === controller) {
        setBusy(false);
        setStatus("");
      }
    }
  };

  const largest = result ? Math.max(0, ...result.cells.map((cell) => Math.abs(cell.effect))) : 0;
  const number = result?.output === "number";
  const moved = (v: number) => (number ? `${v >= 0 ? "+" : "−"}${formatNumber(Math.abs(v))}` : percent(v));
  const top = result ? strongestRegions(result, 6).filter((cell) => (number ? cell.effect !== 0 && Math.abs(cell.effect) >= largest * 0.001 : Math.abs(cell.effect) >= 0.0005)) : [];

  return (
    <div className="max-w-3xl space-y-3">
      <p className="text-xs text-muted-foreground">
        This model reads one picture through <strong>{info.encoder.modelId}</strong>, so it is explained a picture at a time: the picture is cut into a grid, a patch {PATCH} cells wide is covered at each position in turn, and the change in the answer is the effect of what it covered. A cell shows the average over the patches that covered it.
      </p>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <label className={`${labelClass} w-56`}>
          Picture to explain
          <input
            type="file"
            accept="image/*"
            aria-label="Picture to explain"
            className="block w-full text-xs normal-case tracking-normal text-foreground file:mr-2 file:rounded-md file:border file:border-input file:bg-background file:px-2 file:py-1 file:text-xs"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) choose({ file, name: file.name, truth: null });
              e.target.value = "";
            }}
          />
        </label>
        {column && (
          <HubButton variant="outline" size="sm" disabled={busy} onClick={() => void pickSample()}>
            Use a picture from the data
          </HubButton>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        {info.classNames.length >= 2 && (
          <label className={`${labelClass} w-48`}>
            Explain the chance of
            <select className={selectClass} value={positive} onChange={(e) => setPositive(e.target.value)} aria-label="Class to explain">
              <option value="">the class it gives this picture</option>
              {info.classNames.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className={`${labelClass} w-40`}>
          Grid
          <select
            className={selectClass}
            value={grid}
            onChange={(e) => {
              setGrid(Number(e.target.value));
              setResult(null);
            }}
            aria-label="Grid"
          >
            {GRID_SIZES.map((size) => (
              <option key={size} value={size}>
                {size} × {size} ({readingCount(size)} readings)
              </option>
            ))}
          </select>
        </label>
        <HubButton variant="gradient" size="sm" disabled={busy || !chosen} busy={busy} onClick={() => void run()}>
          Explain by region
        </HubButton>
        {busy && (
          <HubButton variant="danger" size="sm" onClick={() => abort.current?.abort()}>
            Stop
          </HubButton>
        )}
      </div>
      {busy && (
        <p aria-live="polite" className="text-[10.5px] text-muted-foreground">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[11px] text-hub-danger">
          {error}
        </p>
      )}
      {!chosen && !busy && !error && <p className="rounded-md border border-dashed p-4 text-xs text-muted-foreground">Choose a picture, then press <strong>Explain by region</strong>. The first run loads the encoder, which is downloaded once.</p>}
      {chosen && (
        <div className="space-y-3">
          <p className="text-[11px] text-muted-foreground">
            {chosen.name}
            {chosen.truth ? <> · the data says <strong>{chosen.truth}</strong></> : null}
          </p>
          <div className="relative inline-block max-w-full overflow-hidden rounded-md border bg-card" data-testid="region-map">
            {/* eslint-disable-next-line @next/next/no-img-element -- an object address made for a file in this browser: there is nothing to optimise */}
            <img src={chosen.url} alt="The picture being explained" className="block max-h-80 min-h-48 w-auto max-w-full" />
            {result && (
              <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${result.grid}, 1fr)`, gridTemplateRows: `repeat(${result.grid}, 1fr)` }}>
                {result.cells.map((cell) => {
                  const s = strength(cell.effect, largest);
                  return (
                    <div
                      key={`${cell.row}-${cell.col}`}
                      title={`${regionName(cell, result.grid)}: ${moved(cell.effect)}`}
                      data-effect={cell.effect.toFixed(4)}
                      style={{ background: s > 0.02 ? `color-mix(in srgb, ${cell.effect > 0 ? UP : DOWN} ${Math.round(s * 75)}%, transparent)` : undefined, boxShadow: "inset 0 0 0 0.5px rgba(255,255,255,0.22)" }}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {result && (
        <div className="space-y-3" data-testid="region-explanation">
          <p className="text-sm">
            The head says <strong>{result.predicted}</strong>{number ? ". Effects are changes in that number." : ` (${chance(Math.max(...result.probabilities))}).`}
            {!number && result.positiveClass !== result.predicted && (
              <>
                {" "}
                Effects are on the chance of <strong>{result.positiveClass}</strong>, {chance(result.prediction)}.
              </>
            )}
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-muted-foreground">
            <span>
              <span aria-hidden className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: UP }} />
              {number ? "raised the number" : `pushed toward ${result.positiveClass}`}
            </span>
            <span>
              <span aria-hidden className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: DOWN }} />
              {number ? "lowered it" : "pushed away from it"}
            </span>
          </div>
          {top.length > 0 ? (
            <ol className="space-y-1 text-xs" aria-label="Regions that moved the answer most">
              {top.map((cell) => (
                <li key={`${cell.row}-${cell.col}`} className="flex items-center gap-2">
                  <span className="w-28 truncate text-right font-medium" title={`Row ${cell.row + 1}, column ${cell.col + 1}`}>
                    {regionName(cell, result.grid)}
                  </span>
                  <span aria-hidden className="h-2 rounded-sm" style={{ width: `${Math.max(2, strength(cell.effect, largest) * 100)}%`, maxWidth: "50%", background: cell.effect > 0 ? UP : DOWN }} />
                  <span className="tabular-nums text-muted-foreground">{moved(cell.effect)}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-muted-foreground">No single region moved the answer. It may rest on the picture as a whole, or on clues that appear twice, so covering one leaves the other.</p>
          )}
          <p className="text-[10.5px] leading-snug text-muted-foreground">
            This is occlusion, not Grad-CAM or SHAP: the effects do not add up to the answer, and a clue that shows in two places (an ear on each side) shows less than it should in each. The encoder crops a picture to a square, so a region it crops away shows no effect.
          </p>
        </div>
      )}
    </div>
  );
}
