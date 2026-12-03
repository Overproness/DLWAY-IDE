"use client";

// Two runs side by side (M5, §4.4): the settings that changed, the layers added, removed or changed, the data, where each ran, the script's changed lines and the results.

import { useEffect, useMemo, useState } from "react";
import { diffGraphs, diffLines, diffMetrics, diffParams, type GraphDiff, type LineChange } from "@/lib/experiments/diff";
import { formatNumber } from "@/lib/experiments/table";
import type { RunRow } from "@/lib/experiments/index";
import { getAsset } from "@/lib/project-store";
import { projectBlobs } from "@/lib/repro/capsule/blobs";
import { capsuleOfRun } from "@/lib/repro/capsule/read";
import type { Capsule } from "@/lib/repro/capsule/schema";
import { cn } from "@/lib/utils";
import { SectionLabel } from "../datahub/ui/hub";

const CONTEXT = 3;

interface Side {
  capsule: Capsule | null;
  code: string | null;
  nodes: { id?: unknown; type?: unknown; config?: Record<string, unknown> }[];
}

async function sideOf(projectId: string, row: RunRow): Promise<Side> {
  const asset = row.kind === "research" ? null : getAsset(row.id, projectId);
  if (!asset) return { capsule: null, code: null, nodes: [] };
  const read = await capsuleOfRun(asset, projectId).catch(() => null);
  const code = read?.capsule.code ? await projectBlobs(projectId).get(read.capsule.code.blob) : null;
  const design = asset.metadata?.design as { nodes?: Side["nodes"] } | undefined;
  return { capsule: read?.capsule ?? null, code, nodes: design?.nodes ?? [] };
}

/** The changed lines with a few lines around each, the rest folded. */
export function hunks(changes: LineChange[], context = CONTEXT): (LineChange | { kind: "fold"; text: string })[] {
  const keep = new Array<boolean>(changes.length).fill(false);
  changes.forEach((change, i) => {
    if (change.kind === "same") return;
    for (let j = Math.max(0, i - context); j <= Math.min(changes.length - 1, i + context); j++) keep[j] = true;
  });
  const out: (LineChange | { kind: "fold"; text: string })[] = [];
  let skipped = 0;
  changes.forEach((change, i) => {
    if (keep[i]) {
      if (skipped) out.push({ kind: "fold", text: `… ${skipped} unchanged line${skipped === 1 ? "" : "s"}` });
      skipped = 0;
      out.push(change);
    } else skipped++;
  });
  if (skipped && out.length) out.push({ kind: "fold", text: `… ${skipped} unchanged line${skipped === 1 ? "" : "s"}` });
  return out;
}

const layerName = (type: string) => type.replace(/_/g, " ");

function Layers({ diff }: { diff: GraphDiff }) {
  const empty = !diff.added.length && !diff.removed.length && !diff.changed.length && !diff.retyped.length;
  if (empty) return <p className="text-[12px] text-muted-foreground">The two designs have the same layers with the same settings.</p>;
  return (
    <ul className="space-y-0.5 text-[12px]">
      {diff.added.map((l) => <li key={`+${l.id}`} className="text-hub-success">+ {layerName(l.type)} added in B</li>)}
      {diff.removed.map((l) => <li key={`-${l.id}`} className="text-hub-danger">− {layerName(l.type)} only in A</li>)}
      {diff.retyped.map((l) => <li key={`~${l.id}`}>{layerName(l.a)} became {layerName(l.b)}</li>)}
      {diff.changed.map((l) => (
        <li key={`c${l.id}`}>
          <span className="font-medium">{layerName(l.type)}</span>: {l.fields.map((f) => `${f.key} ${String(f.a ?? "not set")} → ${String(f.b ?? "not set")}`).join(", ")}
        </li>
      ))}
    </ul>
  );
}

export function DiffPanel({ projectId, a, b }: { projectId: string; a: RunRow; b: RunRow }) {
  const [sides, setSides] = useState<{ key: string; a: Side; b: Side } | null>(null);
  const key = `${a.id}|${b.id}`;
  useEffect(() => {
    let live = true;
    void Promise.all([sideOf(projectId, a), sideOf(projectId, b)]).then(([x, y]) => live && setSides({ key, a: x, b: y }));
    return () => {
      live = false;
    };
  }, [projectId, a, b, key]);
  const mine = sides?.key === key ? sides : null;
  const params = useMemo(() => diffParams(a.params, b.params).filter((c) => !c.key.startsWith("layers.")), [a, b]);
  const metrics = useMemo(() => diffMetrics(a.metrics, b.metrics), [a, b]);
  const graph = useMemo(() => (mine && (mine.a.nodes.length || mine.b.nodes.length) ? diffGraphs(mine.a.nodes, mine.b.nodes) : null), [mine]);
  const code = useMemo(() => (mine?.a.code && mine.b.code && mine.a.code !== mine.b.code ? hunks(diffLines(mine.a.code, mine.b.code)) : null), [mine]);

  const fact = (label: string, x: string, y: string) => (
    <tr key={label} className={cn("border-t border-border/60", x !== y && "bg-hub-warn/[0.06]")}>
      <th scope="row" className="w-32 py-1 pr-2 text-left font-normal text-muted-foreground">{label}</th>
      <td className="py-1 pr-2">{x}</td>
      <td className="py-1">{y}</td>
    </tr>
  );
  const dataOf = (row: RunRow, side: Side | undefined) => `${row.data.name ?? "not recorded"}${row.data.versionNumber ? ` v${row.data.versionNumber}` : ""}${side?.capsule?.data?.contentHash ? ` (${side.capsule.data.contentHash.slice(7, 15)})` : ""}`;
  const environmentOf = (row: RunRow, side: Side | undefined) =>
    side?.capsule ? `${side.capsule.environment.tfjs?.backend ?? side.capsule.environment.python?.device ?? "not recorded"} · DLWAY ${side.capsule.environment.dlway.version}` : [row.runtime?.backend, row.runtime?.device].filter(Boolean).join(" · ") || "not recorded";

  return (
    <div className="space-y-4">
      <table className="w-full text-[12px]">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th />
            <th className="pr-2 font-medium text-foreground">A · {a.name}</th>
            <th className="font-medium text-foreground">B · {b.name}</th>
          </tr>
        </thead>
        <tbody>
          {fact("Data", dataOf(a, mine?.a), dataOf(b, mine?.b))}
          {fact("Seed", a.seed === null ? "none" : String(a.seed), b.seed === null ? "none" : String(b.seed))}
          {fact("Ran on", environmentOf(a, mine?.a), environmentOf(b, mine?.b))}
        </tbody>
      </table>

      <div>
        <SectionLabel right={params.length}>Settings that differ</SectionLabel>
        {params.length === 0 ? (
          <p className="mt-1 text-[12px] text-muted-foreground">None.</p>
        ) : (
          <table className="mt-1 w-full text-[12px]">
            <tbody>{params.map((c) => fact(c.key, String(c.a ?? "not set"), String(c.b ?? "not set")))}</tbody>
          </table>
        )}
      </div>

      {graph && (
        <div>
          <SectionLabel>Layers</SectionLabel>
          <div className="mt-1">
            <Layers diff={graph} />
          </div>
        </div>
      )}

      <div>
        <SectionLabel>Results (B minus A)</SectionLabel>
        <table className="mt-1 w-full font-mono text-[11.5px]">
          <tbody>
            {metrics.map((m) => (
              <tr key={m.metric} className="border-t border-border/60">
                <th scope="row" className="w-40 py-1 pr-2 text-left font-normal text-muted-foreground">{m.metric}</th>
                <td className="py-1 pr-2">{m.a === null ? "—" : formatNumber(m.a)}</td>
                <td className="py-1 pr-2">{m.b === null ? "—" : formatNumber(m.b)}</td>
                <td className="py-1">{m.delta === null ? "" : `${m.delta >= 0 ? "+" : ""}${formatNumber(m.delta)}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <SectionLabel>Script</SectionLabel>
        {!mine ? (
          <p className="mt-1 text-[12px] text-muted-foreground">Reading the stored scripts…</p>
        ) : !mine.a.code || !mine.b.code ? (
          <p className="mt-1 text-[12px] text-muted-foreground">One of these runs did not keep its script.</p>
        ) : !code ? (
          <p className="mt-1 text-[12px] text-muted-foreground">The two ran the same script.</p>
        ) : (
          <pre className="mt-1 max-h-72 overflow-auto rounded-lg border border-border/70 bg-foreground/[0.03] p-2 font-mono text-[10.5px] leading-snug">
            {code.map((line, i) => (
              <div key={i} className={cn(line.kind === "added" && "bg-hub-success/10 text-hub-success", line.kind === "removed" && "bg-hub-danger/10 text-hub-danger", line.kind === "fold" && "text-muted-foreground")}>
                {line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  "}
                {line.text}
              </div>
            ))}
          </pre>
        )}
      </div>
    </div>
  );
}
