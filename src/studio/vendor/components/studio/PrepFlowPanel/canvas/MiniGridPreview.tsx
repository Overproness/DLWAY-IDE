"use client";
import type { DataFrame } from "../../../../lib/ml/preprocessing/types";

const PREVIEW_ROWS = 15;

/** Read-only sampled preview of a single DataFrame — used inside NodeConfigPanel so the user
 *  sees a node's live output as they edit its params (PLAN §4.1), without pulling in the main
 *  grid's header dropdowns/type badges (this is a preview pane, not the editable grid). */
export function MiniGridPreview({ df }: { df: DataFrame | null }) {
  if (!df) {
    return <p className="p-3 text-xs text-muted-foreground">No preview yet, connect this node&apos;s inputs and click Apply.</p>;
  }
  const rows = Math.min(df.rowCount, PREVIEW_ROWS);
  return (
    <div className="overflow-auto rounded border border-studio-border">
      <table className="min-w-full text-xs">
        <thead className="sticky top-0 bg-studio-panel">
          <tr>
            {df.columns.map((col) => (
              <th key={col.name} className="whitespace-nowrap border-b border-studio-border px-2 py-1 text-left font-medium">
                {col.name}
                <span className="ml-1 font-normal text-muted-foreground">{col.type}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, i) => (
            <tr key={i} className="border-b border-studio-border/60">
              {df.columns.map((col) => (
                <td key={col.name} className="whitespace-nowrap px-2 py-1">
                  {col.values[i] == null ? <span className="italic text-muted-foreground">null</span> : String(col.values[i])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t border-studio-border px-2 py-1 text-center text-[10px] text-muted-foreground">
        {df.rowCount.toLocaleString()} row(s) total, showing {rows}
      </p>
    </div>
  );
}
