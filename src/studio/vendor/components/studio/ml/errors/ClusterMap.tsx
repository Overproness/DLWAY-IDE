"use client";

// A map of the analysed rows (module plan M13 §4, "the map with a lasso"): each row a dot at the first two principal components of what the groups were made from (the input
// columns, or what the model learned inside), coloured by its group, hollow when the model was right and solid when it was wrong. Drawing round some dots with the pointer
// (a lasso) selects them, and their rows open like any other list of rows.

import { useMemo, useRef, useState } from "react";
import { insidePolygon, mapOf } from "@/lib/ml/errors/embeddings";
import { HubButton } from "../../datahub/ui/hub";

/** At most this many dots are drawn: a seeded, even sample of the rows. */
const MAX_DOTS = 3000;
const SIZE = 340;
const PAD = 14;
/** One colour a group (up to ten): the first three are the Studio's series colours, the rest a categorical set readable in both themes. */
const COLOURS = ["var(--viz-1)", "var(--viz-2)", "var(--viz-3)", "#9467bd", "#d62728", "#8c564b", "#e377c2", "#7f7f7f", "#bcbd22", "#17becf"];

export interface MapRow {
  /** Index into the predictions. */
  at: number;
  cluster: number;
  wrong: boolean;
  vector: readonly number[];
}

export function ClusterMap({ rows, onOpen }: { rows: readonly MapRow[]; onOpen: (title: string, at: number[]) => void }) {
  const shown = useMemo(() => {
    if (rows.length <= MAX_DOTS) return rows;
    const step = rows.length / MAX_DOTS;
    return Array.from({ length: MAX_DOTS }, (_, i) => rows[Math.floor(i * step)]);
  }, [rows]);
  const layout = useMemo(() => {
    const map = mapOf(shown.map((r) => r.vector));
    const span = (values: number[]) => {
      const lo = Math.min(...values);
      const hi = Math.max(...values);
      return { lo, range: hi - lo || 1 };
    };
    const sx = span(map.x);
    const sy = span(map.y);
    return {
      explained: map.explained,
      dots: shown.map((row, i) => ({ ...row, px: PAD + ((map.x[i] - sx.lo) / sx.range) * (SIZE - 2 * PAD), py: SIZE - PAD - ((map.y[i] - sy.lo) / sy.range) * (SIZE - 2 * PAD) })),
    };
  }, [shown]);
  const [path, setPath] = useState<[number, number][]>([]);
  const [drawing, setDrawing] = useState(false);
  const svg = useRef<SVGSVGElement>(null);
  const point = (event: React.PointerEvent): [number, number] => {
    const box = svg.current!.getBoundingClientRect();
    return [((event.clientX - box.left) / box.width) * SIZE, ((event.clientY - box.top) / box.height) * SIZE];
  };
  const selected = useMemo(() => (path.length >= 3 && !drawing ? layout.dots.filter((d) => insidePolygon(d.px, d.py, path)) : []), [path, drawing, layout]);
  const wrong = selected.filter((d) => d.wrong).length;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-start gap-3">
        <svg
          ref={svg}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="h-[340px] w-[340px] shrink-0 cursor-crosshair touch-none select-none rounded-md border border-border bg-background"
          role="img"
          aria-label={`Map of ${shown.length.toLocaleString()} rows by group; solid dots are rows the model got wrong. Draw round dots to select them.`}
          onPointerDown={(event) => {
            (event.target as Element).setPointerCapture?.(event.pointerId);
            setDrawing(true);
            setPath([point(event)]);
          }}
          onPointerMove={(event) => {
            if (!drawing) return;
            const next = point(event);
            setPath((current) => {
              const last = current[current.length - 1];
              return last && Math.hypot(next[0] - last[0], next[1] - last[1]) < 3 ? current : [...current, next];
            });
          }}
          onPointerUp={() => setDrawing(false)}
        >
          {layout.dots.map((d) => (
            <circle key={d.at} cx={d.px} cy={d.py} r={d.wrong ? 2.6 : 2.2} fill={d.wrong ? COLOURS[d.cluster % COLOURS.length] : "none"} stroke={COLOURS[d.cluster % COLOURS.length]} strokeWidth={d.wrong ? 0 : 0.9} fillOpacity={0.85} />
          ))}
          {path.length > 1 && <polygon points={path.map(([x, y]) => `${x},${y}`).join(" ")} fill="hsl(var(--primary) / 0.08)" stroke="hsl(var(--primary))" strokeWidth={1} strokeDasharray={drawing ? "3 3" : undefined} />}
        </svg>
        <div className="min-w-[12rem] flex-1 space-y-2 text-[11.5px] text-muted-foreground">
          <p>Each dot is a row, coloured by its group; a solid dot is a row the model got wrong. Draw round some dots to select them.</p>
          {selected.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-foreground">
                {selected.length.toLocaleString()} row{selected.length === 1 ? "" : "s"} selected, {wrong.toLocaleString()} wrong ({((wrong / selected.length) * 100).toFixed(0)}%).
              </p>
              <div className="flex gap-1.5">
                <HubButton size="sm" variant="solid" onClick={() => onOpen(`${selected.length.toLocaleString()} rows drawn round on the map`, selected.map((d) => d.at))}>
                  Open rows
                </HubButton>
                <HubButton size="sm" onClick={() => setPath([])}>
                  Clear
                </HubButton>
              </div>
            </div>
          ) : (
            path.length > 0 && !drawing && <p>Nothing inside that line.</p>
          )}
          <p className="text-[11px]">
            The map is the first two principal components ({(layout.explained[0] * 100).toFixed(0)}% and {(layout.explained[1] * 100).toFixed(0)}% of the spread){rows.length > shown.length ? `, ${shown.length.toLocaleString()} of ${rows.length.toLocaleString()} rows drawn` : ""}. Groups apart in many dimensions can overlap on it; the groups themselves were found in all of them.
          </p>
        </div>
      </div>
    </div>
  );
}
