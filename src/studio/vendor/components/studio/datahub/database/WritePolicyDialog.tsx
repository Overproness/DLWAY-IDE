"use client";

// Pipeline writes — how pipelines may write to one saved connection. Reading a table into a pipeline is always allowed; writing is OFF until it is turned on here, in one of five modes
// (lib/database/write/policy.ts). The server enforces whatever is saved; this screen only edits it and shows what pipelines have done (the connection's write log).

import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { DatabaseConnectionPublic } from "@/lib/database/types";
import { DEFAULT_WRITE_MAX_ROWS, MAX_WRITE_ROWS, WRITE_MODES, WRITE_MODE_INFO, normalizeWritePolicy, type WriteMode, type WritePolicy } from "@/lib/database/write/policy";
import { formatRelativeTime } from "../ui/format";
import { HubButton } from "../ui/hub";

export interface WriteLogRow {
  table: string;
  kind: string;
  status: string;
  dryRun: boolean;
  rows: number;
  approval: string;
  mode: string;
  createdAt: number;
  error?: string;
}

/** The names in a box people type them into: separated by commas or lines. */
export function parseTableList(text: string): string[] {
  return normalizeWritePolicy({ mode: "off", tables: text.split(/[\n,]/) }).tables;
}

interface Props {
  connection: DatabaseConnectionPublic | null;
  onClose: () => void;
  onSave: (connectionId: string, policy: WritePolicy) => Promise<void>;
  loadWrites: (connectionId: string) => Promise<WriteLogRow[]>;
}

export function WritePolicyDialog({ connection, onClose, onSave, loadWrites }: Props) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={!!connection} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-xl">
        {/* Keyed by connection: each one opens with what is saved on it, with no state carried over from the last. */}
        {connection && <WritePolicyBody key={connection.id} connection={connection} onClose={onClose} onSave={onSave} loadWrites={loadWrites} saving={saving} setSaving={setSaving} />}
      </DialogContent>
    </Dialog>
  );
}

function WritePolicyBody({
  connection,
  onClose,
  onSave,
  loadWrites,
  saving,
  setSaving,
}: Omit<Props, "connection"> & { connection: DatabaseConnectionPublic; saving: boolean; setSaving: (saving: boolean) => void }) {
  const saved = normalizeWritePolicy(connection.writePolicy);
  const [mode, setMode] = useState<WriteMode>(saved.mode);
  const [tables, setTables] = useState(saved.tables.join("\n"));
  const [maxRows, setMaxRows] = useState(saved.maxRows || DEFAULT_WRITE_MAX_ROWS);
  const [error, setError] = useState<string | null>(null);
  const [writes, setWrites] = useState<WriteLogRow[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadWrites(connection.id)
      .then((rows) => !cancelled && setWrites(rows))
      .catch(() => !cancelled && setWrites([]));
    return () => {
      cancelled = true;
    };
  }, [connection.id, loadWrites]);

  const list = parseTableList(tables);
  const autoWithoutList = mode === "auto" && list.length === 0;

  return (
    <>
      <DialogHeader>
        <DialogTitle>Pipeline writes: {connection.name}</DialogTitle>
        <DialogDescription>
          A pipeline can always read from this connection. Whether it may also change it is up to you, and it is off until you turn it on. The DLWAY server enforces this, a pipeline can&rsquo;t write
          any other way than the one you pick here.
        </DialogDescription>
      </DialogHeader>

      <RadioGroup value={mode} onValueChange={(v) => setMode(v as WriteMode)} className="gap-2.5">
        {WRITE_MODES.map((m) => (
          <div key={m} className="flex items-start gap-2.5 rounded-lg border border-border/70 p-2.5">
            <RadioGroupItem value={m} id={`write-mode-${m}`} className="mt-0.5" />
            <Label htmlFor={`write-mode-${m}`} className="flex flex-col gap-0.5 text-sm font-normal">
              <span className="font-semibold">{WRITE_MODE_INFO[m].label}</span>
              <span className="text-xs text-muted-foreground">{WRITE_MODE_INFO[m].summary}</span>
            </Label>
          </div>
        ))}
      </RadioGroup>

      {mode !== "off" && (
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="write-tables" className="text-xs font-semibold">
              Tables a pipeline may write to
            </Label>
            <textarea
              id="write-tables"
              value={tables}
              onChange={(e) => setTables(e.target.value)}
              rows={3}
              placeholder={"orders\nsales.daily_totals"}
              className="w-full rounded-md border border-input bg-transparent px-2 py-1.5 font-mono text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              One per line or comma-separated: a bare name (any schema) or schema.table.{" "}
              {mode === "auto" ? "Auto writes without asking, so it only ever writes to the tables listed here." : "Leave it empty to allow every table."}
            </p>
            {autoWithoutList && <p className="text-[11px] text-destructive">Auto needs at least one table on the list.</p>}
          </div>
          <div className="space-y-1">
            <Label htmlFor="write-max-rows" className="text-xs font-semibold">
              Most rows in one write
            </Label>
            <Input
              id="write-max-rows"
              type="number"
              min={1}
              max={MAX_WRITE_ROWS}
              value={maxRows}
              onChange={(e) => setMaxRows(Math.max(1, Math.min(MAX_WRITE_ROWS, Math.floor(Number(e.target.value)) || 1)))}
              className="h-8 w-40 text-sm"
            />
            <p className="text-[11px] text-muted-foreground">
              A write is one request and one transaction, so there is a ceiling: up to {MAX_WRITE_ROWS.toLocaleString()}. A write with more rows is refused.
            </p>
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <span className="text-xs font-semibold">Recent writes by pipelines</span>
        {writes === null ? (
          <p className="text-[11px] text-muted-foreground">Loading…</p>
        ) : writes.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">None yet.</p>
        ) : (
          <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border/70 p-2 text-[11px]">
            {writes.slice(0, 20).map((w, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-2 font-mono">
                <span className="text-muted-foreground">{formatRelativeTime(w.createdAt)}</span>
                <span>{w.dryRun ? "dry run" : w.status}</span>
                <span>
                  {w.kind} {w.rows.toLocaleString()} rows → {w.table}
                </span>
                <span className="text-muted-foreground">
                  (mode {w.mode}, approval {w.approval})
                </span>
                {w.error && <span className="text-destructive">{w.error}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && <p className="text-xs text-destructive">{error}</p>}
      <DialogFooter>
        <HubButton variant="outline" onClick={onClose} disabled={saving}>
          Cancel
        </HubButton>
        <HubButton
          variant="gradient"
          disabled={saving || autoWithoutList}
          onClick={() => {
            setSaving(true);
            setError(null);
            onSave(connection.id, { mode, tables: list, maxRows })
              .then(onClose)
              .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
              .finally(() => setSaving(false));
          }}
        >
          {saving ? "Saving…" : "Save"}
        </HubButton>
      </DialogFooter>
    </>
  );
}
