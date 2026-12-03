"use client";

// Column-level lineage (the "Column level" option of artboard 13a's lineage view): one lane per
// version, each column a pill, and links drawn between them. Pick a column to trace it upstream,
// downstream or both; the side panel explains every hop (which recipe step renamed, changed or
// derived it) and what depends on it. Built by lib/dataHub/lineage — see columnLineage.ts for how
// steps are traced and where the result is approximate.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { loadColumnLineage } from "@/lib/dataHub/lineage/lineageLoader";
import { columnKey, traceColumn, type ColumnLineage, type ColumnLink, type ColumnLinkKind } from "@/lib/dataHub/lineage/columnLineage";
import { cn } from "@/lib/utils";
import { Callout, Hint, LoadingMessage, Panel, SectionLabel, Segmented, Tag } from "../ui/hub";

const KIND_LABEL: Record<ColumnLinkKind, string> = {
  passthrough: "unchanged",
  modified: "changed",
  renamed: "renamed",
  derived: "derived",
  "name-match": "same name · unverified",
};

const KIND_TONE: Record<ColumnLinkKind, "neutral" | "accent" | "warn" | "success" | "magenta"> = {
  passthrough: "neutral",
  modified: "warn",
  renamed: "accent",
  derived: "magenta",
  "name-match": "neutral",
};

type Direction = "both" | "up" | "down";

interface Selection {
  versionId: string;
  column: string;
}

export function ColumnLineageView({ datasetId, currentVersionId, initialColumn }: { datasetId: string; currentVersionId: string; initialColumn?: string | null }) {
  const [lineage, setLineage] = useState<ColumnLineage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection | null>(initialColumn ? { versionId: currentVersionId, column: initialColumn } : null);
  const [direction, setDirection] = useState<Direction>("both");
  const [filter, setFilter] = useState("");

  useEffect(() => {
    let cancelled = false;
    loadColumnLineage(datasetId)
      .then((result) => !cancelled && setLineage(result))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [datasetId]);

  const trace = useMemo(() => (lineage && selection ? traceColumn(lineage, selection.versionId, selection.column, direction) : null), [lineage, selection, direction]);

  // Pill positions, measured after layout, drive the SVG links.
  const containerRef = useRef<HTMLDivElement>(null);
  const pillRefs = useRef(new Map<string, HTMLElement>());
  const [positions, setPositions] = useState<Map<string, { left: number; right: number; y: number }>>(new Map());
  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const box = container.getBoundingClientRect();
    const next = new Map<string, { left: number; right: number; y: number }>();
    for (const [key, el] of pillRefs.current) {
      const r = el.getBoundingClientRect();
      next.set(key, { left: r.left - box.left + container.scrollLeft, right: r.right - box.left + container.scrollLeft, y: r.top - box.top + container.scrollTop + r.height / 2 });
    }
    setPositions(next);
  }, []);
  useLayoutEffect(() => {
    if (!lineage) return;
    const frame = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    if (containerRef.current) observer.observe(containerRef.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [lineage, filter, measure]);

  if (error) return <Callout tone="danger">{error}</Callout>;
  if (!lineage) return <LoadingMessage>Tracing columns through this dataset&apos;s recipes…</LoadingMessage>;

  const tabularVersions = lineage.versions.filter((v) => v.columns.length > 0);
  if (tabularVersions.length === 0) {
    return <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">Column lineage covers tabular datasets. This one has no version with a single table to read columns from.</div>;
  }

  const q = filter.trim().toLowerCase();
  const visibleColumns = (columns: string[], versionId: string) =>
    columns.filter((c) => !q || c.toLowerCase().includes(q) || (trace?.columns.has(columnKey(versionId, c)) ?? false));
  const selectedKey = selection ? columnKey(selection.versionId, selection.column) : null;
  const linkActive = (l: ColumnLink) => !trace || trace.links.has(l);
  const hops = trace ? [...trace.links].sort((a, b) => (lineage.versions.find((v) => v.id === a.toVersionId)?.versionNumber ?? 0) - (lineage.versions.find((v) => v.id === b.toVersionId)?.versionNumber ?? 0)) : [];
  const downstream = selection && trace ? [...traceColumn(lineage, selection.versionId, selection.column, "down").columns].filter((k) => k !== selectedKey) : [];
  const versionNumber = (id: string) => lineage.versions.find((v) => v.id === id)?.versionNumber ?? "?";
  const droppedHere = selection ? lineage.dropped.filter((d) => trace?.columns.has(columnKey(d.versionId, d.column))) : [];

  return (
    <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b border-border/70 px-4 py-2">
          <input
            id="column-lineage-filter"
            aria-label="Filter columns"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="filter columns…"
            className="w-56 rounded-md border border-border bg-background px-2.5 py-1 font-mono text-xs outline-none focus:border-primary/60"
          />
          <Segmented
            size="sm"
            value={direction}
            onChange={setDirection}
            options={[
              { value: "up", label: "upstream" },
              { value: "both", label: "both" },
              { value: "down", label: "downstream" },
            ]}
          />
          <span className="ml-auto font-mono text-[10.5px] text-muted-foreground">click a column to trace it · click again to clear</span>
        </div>
        <div ref={containerRef} onScroll={measure} className="hub-dots relative min-h-0 flex-1 overflow-auto">
          <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden="true">
            {lineage.links.map((l, i) => {
              const from = positions.get(columnKey(l.fromVersionId, l.fromColumn));
              const to = positions.get(columnKey(l.toVersionId, l.toColumn));
              if (!from || !to) return null;
              const active = linkActive(l);
              const mid = (from.right + to.left) / 2;
              return (
                <path
                  key={i}
                  d={`M ${from.right} ${from.y} C ${mid} ${from.y}, ${mid} ${to.y}, ${to.left} ${to.y}`}
                  fill="none"
                  stroke={l.kind === "name-match" ? "hsl(var(--muted-foreground))" : "hsl(var(--primary))"}
                  strokeDasharray={l.kind === "name-match" ? "4 4" : undefined}
                  strokeWidth={trace && active ? 1.8 : 1}
                  opacity={trace ? (active ? 0.95 : 0.06) : 0.28}
                />
              );
            })}
          </svg>
          <div className="relative flex min-w-max gap-[110px] px-6 py-5">
            {tabularVersions.map((v) => (
              <div key={v.id} className="flex w-[190px] flex-col gap-1.5">
                <div className="mb-1 flex flex-col">
                  <span className={cn("font-mono text-[10px] uppercase tracking-[0.12em]", v.id === currentVersionId ? "text-primary" : "text-muted-foreground")}>
                    v{v.versionNumber}
                    {v.id === currentVersionId ? " · current" : ""}
                  </span>
                  <span className="truncate text-xs text-muted-foreground" title={v.recipeName ? `recipe: ${v.recipeName}` : v.label}>
                    {v.recipeName ? `⇄ ${v.recipeName}` : v.label}
                  </span>
                </div>
                {visibleColumns(v.columns, v.id).map((c) => {
                  const key = columnKey(v.id, c);
                  const inTrace = trace?.columns.has(key) ?? false;
                  return (
                    <button
                      key={key}
                      type="button"
                      ref={(el) => {
                        if (el) pillRefs.current.set(key, el);
                        else pillRefs.current.delete(key);
                      }}
                      onClick={() => setSelection((cur) => (cur && columnKey(cur.versionId, cur.column) === key ? null : { versionId: v.id, column: c }))}
                      className={cn(
                        "truncate rounded-md border px-2 py-[3px] text-left font-mono text-[11.5px] transition-opacity",
                        key === selectedKey ? "border-primary bg-primary/15 font-semibold text-primary" : inTrace ? "border-primary/50 bg-card text-foreground" : "border-border bg-card text-foreground/80",
                        trace && !inTrace && "opacity-35",
                      )}
                      title={c}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>

      <aside className="flex w-[300px] shrink-0 flex-col gap-[9px] overflow-y-auto border-l border-border/70 p-3.5">
        {!selection ? (
          <>
            <SectionLabel>Trace a column</SectionLabel>
            <Panel className="px-[13px] py-[11px] text-[12px] text-muted-foreground">
              Pick any column to see where it came from and what was built from it, across {tabularVersions.length} version{tabularVersions.length === 1 ? "" : "s"}.
            </Panel>
          </>
        ) : (
          <>
            <SectionLabel>
              {selection.column} · v{versionNumber(selection.versionId)}
            </SectionLabel>
            {downstream.length === 0 ? (
              <Panel className="px-[13px] py-[11px] text-[12px] text-muted-foreground">No later version uses this column.</Panel>
            ) : (
              <Panel tone="danger" className="flex flex-col gap-1.5 px-[13px] py-[11px]">
                <span className="text-[12.5px] font-semibold text-hub-danger">
                  Changing or removing it affects {downstream.length} column{downstream.length === 1 ? "" : "s"} downstream
                </span>
                <span className="font-mono text-[11px] text-foreground/75">{downstream.map((k) => `v${versionNumber(k.split("::")[0])} ${k.split("::").slice(1).join("::")}`).join(", ")}</span>
              </Panel>
            )}

            <SectionLabel className="mt-2">Hops</SectionLabel>
            {hops.length === 0 && <span className="text-xs text-muted-foreground">No links recorded for this column.</span>}
            {hops.map((l, i) => (
              <div key={i} className="flex flex-col gap-1 rounded-lg border border-border px-2.5 py-2 text-xs">
                <span className="flex items-center gap-1.5 font-mono text-[11px]">
                  <span className="truncate">
                    v{versionNumber(l.fromVersionId)} {l.fromColumn}
                  </span>
                  <span className="text-muted-foreground">→</span>
                  <span className="truncate font-semibold">
                    v{versionNumber(l.toVersionId)} {l.toColumn}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-1">
                  <Tag tone={KIND_TONE[l.kind]}>{KIND_LABEL[l.kind]}</Tag>
                  {l.steps.some((s) => s.approximate) && <Tag title="A step couldn't run without data, so this link comes from its settings">approximate</Tag>}
                  {l.steps.some((s) => s.opaque) && <Tag tone="warn" title="The step doesn't say which columns it reads">may depend on all columns</Tag>}
                </span>
                {l.steps.length > 0 && <span className="text-[11px] text-muted-foreground">{l.steps.map((s) => `${s.label} (${s.effect})`).join(" → ")}</span>}
              </div>
            ))}

            {droppedHere.length > 0 && (
              <>
                <SectionLabel className="mt-2">Dropped</SectionLabel>
                {droppedHere.map((d, i) => (
                  <span key={i} className="text-xs text-muted-foreground">
                    <span className="font-mono text-foreground/85">{d.column}</span> removed by “{d.stepLabel}” on the way to v{versionNumber(d.intoVersionId)}
                  </span>
                ))}
              </>
            )}
          </>
        )}

        {lineage.notes.length > 0 && (
          <div className="mt-auto flex flex-col gap-1 pt-3">
            {lineage.notes.map((note) => (
              <Hint key={note}>{note}</Hint>
            ))}
          </div>
        )}
        <Hint className={lineage.notes.length > 0 ? undefined : "mt-auto"}>Covers recipe versions of this dataset. PrepFlow flows and model inputs aren&apos;t traced at column level yet.</Hint>
      </aside>
    </div>
  );
}
