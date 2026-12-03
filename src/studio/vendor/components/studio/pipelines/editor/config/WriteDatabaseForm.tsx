"use client";
import { useEffect, useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { WriteDatabaseAdapterConfig } from "@/lib/pipelines/adapters/writeDatabaseAdapter";
import { WRITE_KIND_HELP, WRITE_KIND_LABEL, writeTableLabel, type WriteTableRef } from "@/lib/pipelines/data/databaseWrite";
import { canWriteTo, normalizeWritePolicy, WRITE_KINDS, WRITE_MODE_INFO, type WritePolicy } from "@/lib/database/write/policy";
import { authorizedGet } from "./accountApi";

const FIELD = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";
const SELECT = "h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs";

interface ConnectionChoice {
  id: string;
  name: string;
  engine: string;
  policy: WritePolicy;
}

function useConnections() {
  const [state, setState] = useState<{ list: ConnectionChoice[] | null; error: string | null }>({ list: null, error: null });
  useEffect(() => {
    let cancelled = false;
    void authorizedGet("/api/studio/database/connections").then((result) => {
      if (cancelled) return;
      if (!result.ok) return setState({ list: [], error: result.message });
      const raw = Array.isArray(result.body.connections) ? (result.body.connections as { id?: string; name?: string; engine?: string; writePolicy?: unknown }[]) : [];
      setState({
        list: raw.filter((c) => c.id && canWriteTo(c.engine ?? "")).map((c) => ({ id: c.id!, name: c.name ?? c.id!, engine: c.engine ?? "", policy: normalizeWritePolicy(c.writePolicy) })),
        error: null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

interface ListedTable {
  engine: string;
  kind: string;
  database?: string;
  schema?: string;
  name: string;
}

function useTables(connectionId: string) {
  const [state, setState] = useState<{ forConnection: string; tables: WriteTableRef[]; error: string | null } | null>(null);
  useEffect(() => {
    if (!connectionId) return;
    let cancelled = false;
    void authorizedGet(`/api/studio/database/connections/${encodeURIComponent(connectionId)}/schema`).then((result) => {
      if (cancelled) return;
      if (!result.ok) return setState({ forConnection: connectionId, tables: [], error: result.message });
      const schemas = (result.body.schema as { schemas?: { tables?: { ref?: ListedTable }[] }[] } | undefined)?.schemas ?? [];
      // Only ordinary tables can be written to: a view or a collection isn't offered. For MySQL the "schema" a write names is the database.
      const tables = schemas
        .flatMap((s) => (s.tables ?? []).map((t) => t.ref))
        .filter((ref): ref is ListedTable => !!ref?.name && ref.kind === "table")
        .map((ref): WriteTableRef => ({ engine: ref.engine, schema: ref.engine === "mysql" ? (ref.schema ?? ref.database) : ref.schema, name: ref.name }));
      setState({ forConnection: connectionId, tables, error: null });
    });
    return () => {
      cancelled = true;
    };
  }, [connectionId]);
  return connectionId && state?.forConnection === connectionId ? state : null;
}

export function WriteDatabaseForm({ config, update }: { config: WriteDatabaseAdapterConfig; update: (config: WriteDatabaseAdapterConfig) => void }) {
  const id = useId();
  const connections = useConnections();
  const schema = useTables(config.connectionId);
  const chosen = connections.list?.find((c) => c.id === config.connectionId);
  const tableKey = (t: WriteTableRef) => JSON.stringify([t.engine, t.schema ?? null, t.name]);
  const chosenKey = config.table.name ? tableKey(config.table) : "";
  const tableOptions = schema?.tables ?? [];
  const mode = chosen?.policy.mode;

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Writes the connected rows into a table of one of your saved database connections. The one step that changes something outside this project. The password stays on DLWAY&rsquo;s server, which
        also decides whether this connection allows pipeline writes and what each write has to be approved with. It runs in one transaction: every row, or none.
      </p>

      <div className="space-y-1">
        <Label htmlFor={`${id}-connection`} className={FIELD}>
          Connection
        </Label>
        <select
          id={`${id}-connection`}
          className={SELECT}
          value={config.connectionId}
          onChange={(e) => {
            const picked = connections.list?.find((c) => c.id === e.target.value);
            update({ ...config, connectionId: e.target.value, connectionName: picked?.name, table: { engine: picked?.engine ?? "", name: "" } });
          }}
        >
          <option value="">{connections.list === null ? "Loading…" : "Choose a connection"}</option>
          {config.connectionId && !connections.list?.some((c) => c.id === config.connectionId) && <option value={config.connectionId}>{config.connectionName ?? config.connectionId}</option>}
          {(connections.list ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.engine}), writes: {WRITE_MODE_INFO[c.policy.mode].label.toLowerCase()}
            </option>
          ))}
        </select>
        {connections.error && <p className="text-[11px] text-destructive">{connections.error}</p>}
        {config.connectionId && connections.list && !connections.error && !chosen && (
          <p className="text-[11px] text-hub-warn">
            {config.connectionName ? `“${config.connectionName}”` : "This connection"} isn&rsquo;t one of your Postgres, MySQL or SQL Server connections, a pipeline that came from someone else points
            at theirs. Choose one of yours.
          </p>
        )}
        {connections.list && connections.list.length === 0 && !connections.error && (
          <p className="text-[11px] text-muted-foreground">No Postgres, MySQL or SQL Server connections saved yet, add one in Data Hub first.</p>
        )}
        {chosen && mode === "off" && (
          <p className="text-[11px] text-hub-warn">Writing is off for this connection, so this step fails until you turn it on: Data Hub → Database connections → {chosen.name} → Pipeline writes.</p>
        )}
        {chosen && mode && mode !== "off" && (
          <p className="text-[10px] text-muted-foreground">
            <strong>{WRITE_MODE_INFO[mode].label}.</strong> {WRITE_MODE_INFO[mode].summary}
            {chosen.policy.tables.length > 0 ? ` Allowed tables: ${chosen.policy.tables.join(", ")}.` : ""} Up to {chosen.policy.maxRows.toLocaleString()} rows per write.
          </p>
        )}
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${id}-table`} className={FIELD}>
          Table
        </Label>
        <select
          id={`${id}-table`}
          className={SELECT}
          value={chosenKey}
          disabled={!config.connectionId}
          onChange={(e) => {
            const table = tableOptions.find((t) => tableKey(t) === e.target.value);
            if (table) update({ ...config, table: { ...table, displayName: writeTableLabel(table) } });
          }}
        >
          <option value="">{!config.connectionId ? "Choose a connection first" : schema === null ? "Loading tables…" : "Choose a table"}</option>
          {chosenKey && !tableOptions.some((t) => tableKey(t) === chosenKey) && <option value={chosenKey}>{writeTableLabel(config.table)}</option>}
          {tableOptions.map((t) => (
            <option key={tableKey(t)} value={tableKey(t)}>
              {writeTableLabel(t)}
            </option>
          ))}
        </select>
        {schema?.error && <p className="text-[11px] text-destructive">{schema.error}</p>}
        <p className="text-[10px] text-muted-foreground">
          The table has to exist: a pipeline never creates one. The dataset&rsquo;s columns are matched to the table&rsquo;s by name, and a column the table doesn&rsquo;t have stops the write.
        </p>
      </div>

      <div className="space-y-2">
        <Label className={FIELD}>How the rows are written</Label>
        <RadioGroup value={config.kind} onValueChange={(v) => update({ ...config, kind: (WRITE_KINDS as readonly string[]).includes(v) ? (v as WriteDatabaseAdapterConfig["kind"]) : "append" })}>
          {WRITE_KINDS.map((kind) => (
            <div key={kind} className="flex items-center gap-2">
              <RadioGroupItem value={kind} id={`${id}-${kind}`} />
              <Label htmlFor={`${id}-${kind}`} className="text-xs font-normal">
                {WRITE_KIND_LABEL[kind]}
              </Label>
            </div>
          ))}
        </RadioGroup>
        <p className="text-[10px] text-muted-foreground">{WRITE_KIND_HELP[config.kind]}</p>
      </div>

      {config.kind === "upsert" && (
        <div className="space-y-1">
          <Label htmlFor={`${id}-keys`} className={FIELD}>
            Key columns
          </Label>
          <Input
            id={`${id}-keys`}
            value={(config.keyColumns ?? []).join(", ")}
            placeholder="id"
            onChange={(e) => {
              const columns = e.target.value
                .split(",")
                .map((c) => c.trim())
                .filter(Boolean);
              update({ ...config, keyColumns: columns.length > 0 ? columns : undefined });
            }}
            className="h-8 text-xs"
          />
          <p className="text-[10px] text-muted-foreground">
            The columns that say which rows are the same row (comma-separated). They must be the table&rsquo;s primary key or one of its unique indexes, otherwise matching by them would add
            duplicates instead of replacing, and the write is refused.
          </p>
        </div>
      )}
    </>
  );
}
