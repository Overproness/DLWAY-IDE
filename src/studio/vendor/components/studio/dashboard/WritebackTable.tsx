// dashboard/WritebackTable.tsx
// The write-back object: the rows of a table with the editable columns as boxes. What the viewer types is held until Save, which writes it back to the dataset as a new version (see writebackSave.ts).
import { useState } from "react";
import { Save, Undo2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CellValue } from "@/lib/ml/preprocessing/types";
import type { WritebackEdit } from "./writeback";

export interface WritebackHost {
  columns: { name: string; editable: boolean; key: boolean }[];
  rows: Record<string, CellValue>[];
  allowNewRows: boolean;
  /** Why saving isn't possible for this viewer, if it isn't. */
  disabledReason?: string;
  save: (edits: WritebackEdit[], newRows: Record<string, unknown>[]) => Promise<{ ok: boolean; message: string }>;
}

const SHOWN_ROWS = 200;

export function WritebackTable({ host, keyColumns }: { host: WritebackHost; keyColumns: string[] }) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<Record<string, string>[]>([]);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const cellId = (row: number, column: string): string => `${row}\u0000${column}`;
  const pending = Object.keys(typed).length + added.length;

  const edits = (): WritebackEdit[] =>
    Object.entries(typed).map(([id, value]) => {
      const [rowText, column] = id.split("\u0000");
      const row = host.rows[Number(rowText)];
      return { key: Object.fromEntries(keyColumns.map((k) => [k, row[k] ?? null])), column, value };
    });

  const save = async () => {
    setSaving(true);
    try {
      const result = await host.save(edits(), added);
      setStatus(result);
      if (result.ok) { setTyped({}); setAdded([]); }
    } finally {
      setSaving(false);
    }
  };

  if (host.columns.length === 0) return <div className="p-2 text-[11px] text-muted-foreground/60" data-object="writeback">Choose the table, its key columns and the columns that can be edited in the Marks panel.</div>;
  return (
    <div className="flex h-full w-full flex-col" data-object="writeback">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-[11px]">
          <thead>
            <tr>
              {host.columns.map((c) => <th key={c.name} className="sticky top-0 border-b border-studio-border bg-studio-bg px-1.5 py-1 text-left font-medium">{c.name}{c.editable ? " ✎" : ""}</th>)}
            </tr>
          </thead>
          <tbody>
            {host.rows.slice(0, SHOWN_ROWS).map((row, r) => (
              <tr key={r}>
                {host.columns.map((c) => (
                  <td key={c.name} className="border-b border-studio-border/40 px-1 py-0.5">
                    {c.editable ? (
                      <input
                        className="h-6 w-full min-w-12 rounded border border-studio-border bg-studio-bg px-1 text-[11px]"
                        aria-label={`${c.name} of ${keyColumns.map((k) => String(row[k] ?? "")).join(" ")}`}
                        value={typed[cellId(r, c.name)] ?? String(row[c.name] ?? "")}
                        disabled={!!host.disabledReason}
                        onChange={(e) => setTyped((prev) => ({ ...prev, [cellId(r, c.name)]: e.target.value }))}
                      />
                    ) : (
                      <span className="px-1">{String(row[c.name] ?? "")}</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
            {added.map((row, i) => (
              <tr key={`new${i}`}>
                {host.columns.map((c) => (
                  <td key={c.name} className="border-b border-studio-border/40 px-1 py-0.5">
                    <input
                      className="h-6 w-full min-w-12 rounded border border-dashed border-studio-border bg-studio-bg px-1 text-[11px]"
                      aria-label={`${c.name} of new row ${i + 1}`}
                      value={row[c.name] ?? ""}
                      disabled={!c.editable && !c.key}
                      onChange={(e) => setAdded((prev) => prev.map((x, j) => (j === i ? { ...x, [c.name]: e.target.value } : x)))}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-studio-border p-1.5">
        <Button size="sm" className="h-7 gap-1" disabled={pending === 0 || saving || !!host.disabledReason} onClick={(e) => { e.stopPropagation(); void save(); }}>
          <Save className="h-3 w-3" /> Save{pending > 0 ? ` (${pending})` : ""}
        </Button>
        <Button size="sm" variant="outline" className="h-7 gap-1" disabled={pending === 0 || saving} onClick={(e) => { e.stopPropagation(); setTyped({}); setAdded([]); setStatus(null); }}>
          <Undo2 className="h-3 w-3" /> Discard
        </Button>
        {host.allowNewRows && (
          <Button size="sm" variant="outline" className="h-7 gap-1" disabled={!!host.disabledReason} onClick={(e) => { e.stopPropagation(); setAdded((prev) => [...prev, {}]); }}>
            <Plus className="h-3 w-3" /> Add row
          </Button>
        )}
        <span role="status" className={`min-w-0 flex-1 truncate text-[10px] ${status && !status.ok ? "text-destructive" : "text-muted-foreground"}`}>{host.disabledReason ?? status?.message ?? ""}</span>
      </div>
    </div>
  );
}
