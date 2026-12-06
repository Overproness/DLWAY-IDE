"use client";

// Connections — design artboard 15b ("active connections as rich cards · catalog grid · Postgres
// sheet floats above"; 15a is superseded). Presentation over DataHub.tsx's real connection state
// and handlers: GET/POST/DELETE /api/studio/database/connections, server-side test, schema
// discovery, table preview, and live/snapshot import (tables become datasets in the library).
//
// Card figures are all real: health and last-check time come from the server's last test, "tables
// found" from the cached schema snapshot, "imported" counts saved table/mode imports in this project.
// Latency is the server-to-database round trip timed around the last successful test, labelled as such. Auth options
// the connectors don't support (IAM, SSH tunnel) are shown disabled; "Request a connector" is text.

import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { RefreshCw, X } from "lucide-react";
import type { DatabaseConnectionPublic, DatabaseEngine, DatabaseRowsResult, SchemaSnapshot, TableMeta } from "@/lib/database/types";
import { databaseTableKey } from "@/lib/dataHub/model/importedDatabaseTables";
import type { DatabaseImportMode } from "@/lib/database/snapshotMode";
import { cn } from "@/lib/utils";
import { Callout, CenterMessage, Dot, FieldLabel, HubButton, HubScreen, HubTopBar, IconButton, LoadingMessage, Pill, SectionLabel, Spacer, Toggle, TypeBadge, hubInputClass } from "../ui/hub";
import { formatCompact, formatRelativeTime } from "../ui/format";
import { ENGINE_ORDER, engineAvailable, engineMeta, WEBSITE_ONLY } from "./engineMeta";
import { WritePolicyDialog, type WriteLogRow } from "./WritePolicyDialog";
import { useElementWidth } from "../../shell/PriorityBar";
import { CloudStorageConnections } from "./CloudStorageConnections";
import { CloudDriveAccounts } from "./CloudDriveAccounts";
import type { DriveProviderId } from "@/lib/cloudDrive/types";
import { SqlPanel, type SqlRequestBody, type SqlResponse } from "./SqlPanel";
import { canWriteTo, WRITE_MODE_INFO, type WritePolicy } from "@/lib/database/write/policy";
import { DEFAULT_PRIVACY, PRIVACY_INFO, PRIVACY_LEVELS, parsePrivacy, type PrivacyLevel } from "@/lib/governance/privacy";

/** The website's server tests a connection; on the desktop there is no server, DLWAY itself on this computer does. */
const IN_DESKTOP = process.env.NEXT_PUBLIC_DLWAY_DESKTOP === "1";
const LATENCY_HINT = IN_DESKTOP ? "Round trip from DLWAY on this computer to your database during the last test." : "Round trip from the DLWAY server to your database during the last test, not from this browser.";
import { connectionSummary, connectionTableCount, initialDatabaseForm, tableDisplayName, type DatabaseFormState, type HttpAuthMode, type VectorProvider } from "./connectionForm";

const SQL_ENGINES = new Set<DatabaseEngine>(["postgres", "mysql", "mssql", "redshift", "snowflake", "mongodb"]);
const SHEET_CLASS =
  "absolute bottom-6 right-6 top-[68px] z-20 flex flex-col overflow-hidden rounded-2xl border border-primary/35 bg-popover text-popover-foreground shadow-[0_30px_80px_hsl(0_0%_0%/0.55),0_0_0_1px_hsl(0_0%_0%/0.2)]";
const SHEET_STYLE = { backgroundImage: "linear-gradient(180deg, hsl(var(--primary) / 0.08), transparent 40%)" };
// A sheet sits beside the list when the list keeps room to be read (CONTENT_MIN, besides its left padding); otherwise it opens over
// the list, which keeps its whole width underneath, rather than squeezing it to a word a line.
const NEW_SHEET_WIDTH = 372;
const BROWSE_SHEET_MAX = 820;
const SHEET_INSET = 24;
const SHEET_GAP = 32;
const CONTENT_MIN = 520;
const CONTENT_LEFT = 44;

export interface ConnectionsScreenProps {
  connections: DatabaseConnectionPublic[];
  busy: boolean;
  status: string;
  form: DatabaseFormState;
  setForm: Dispatch<SetStateAction<DatabaseFormState>>;
  newConnectionOpen: boolean;
  setNewConnectionOpen: (open: boolean) => void;
  importMode: DatabaseImportMode;
  setImportMode: (mode: DatabaseImportMode) => void;
  selectedConnectionId: string | null;
  schema: SchemaSnapshot | null;
  selectedTable: TableMeta | null;
  preview: DatabaseRowsResult | null;
  isImported: (connectionId: string, table: TableMeta, mode: DatabaseImportMode) => boolean;
  importedCount: (connectionId: string) => number;
  onClose: () => void;
  onRefresh: () => void;
  onSave: () => Promise<DatabaseConnectionPublic | null>;
  onTest: (connectionId: string) => Promise<void>;
  onDelete: (connectionId: string) => void;
  onSelectConnection: (connection: DatabaseConnectionPublic) => void;
  onRefreshSchema: (connectionId: string) => void;
  onPreviewTable: (connectionId: string, table: TableMeta) => void;
  onImportTable: (connectionId: string, table: TableMeta, mode: DatabaseImportMode) => Promise<string | null>;
  onOpenDataset: (datasetId: string) => void;
  /** Saves how pipelines may write to a connection (off until turned on). */
  onSaveWritePolicy: (connectionId: string, policy: WritePolicy) => Promise<void>;
  /** Runs a native SQL query on a connection (one read statement; the server checks it). */
  onRunSql: (connectionId: string, body: SqlRequestBody) => Promise<SqlResponse>;
  /** Keeps the rows of a query as a dataset; gives its id. */
  onSaveQueryAsDataset: (connectionId: string, name: string, headers: string[], rows: (string | number)[][]) => Promise<string | null>;
  /** Sets where a connection's data may go (Public, Organizational, Private). */
  onSaveConnectionPrivacy: (connectionId: string, privacy: PrivacyLevel) => Promise<void>;
  /** What pipelines have done to a connection, newest first. */
  onLoadWrites: (connectionId: string) => Promise<WriteLogRow[]>;
  /** Opens the Add data wizard on its cloud-bucket source, where a bucket is connected. */
  onAddCloudBucket?: () => void;
  /** Opens the wizard on Google Drive or OneDrive. */
  onAddCloudDrive?: (provider: DriveProviderId) => void;
}

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn("flex min-w-0 flex-col gap-[5px]", className)}>
      <FieldLabel>{label}</FieldLabel>
      {children}
    </label>
  );
}

export function ConnectionsScreen(props: ConnectionsScreenProps) {
  const { connections, busy, status, form, setForm, newConnectionOpen, setNewConnectionOpen, importMode, setImportMode, onClose } = props;
  const [browsingId, setBrowsingId] = useState<string | null>(null);
  const [sqlAuth, setSqlAuth] = useState<"password" | "connectionString">("password");
  const [imported, setImported] = useState<{ key: string; datasetId: string } | null>(null);
  const [writesFor, setWritesFor] = useState<string | null>(null);
  const [sqlOpen, setSqlOpen] = useState(false);

  const update = <K extends keyof DatabaseFormState>(key: K, value: DatabaseFormState[K]) => setForm((prev) => ({ ...prev, [key]: value }));
  const input = (key: keyof DatabaseFormState, placeholder?: string, type = "text") => (
    <input type={type} value={String(form[key] ?? "")} placeholder={placeholder} onChange={(e) => update(key, e.target.value as never)} className={cn(hubInputClass, "bg-background")} />
  );

  const startNew = (engine: DatabaseEngine) => {
    setForm((prev) => ({ ...initialDatabaseForm(engine), name: prev.engine === engine ? prev.name : "" }));
    setSqlAuth("password");
    setBrowsingId(null);
    setNewConnectionOpen(true);
  };

  const browse = (connection: DatabaseConnectionPublic) => {
    setNewConnectionOpen(false);
    setBrowsingId(connection.id);
    setImported(null);
    props.onSelectConnection(connection);
  };

  const saveAndBrowse = async () => {
    const saved = await props.onSave();
    if (!saved) return;
    browse(saved);
    await props.onTest(saved.id);
  };

  const browsing = connections.find((c) => c.id === browsingId) ?? null;
  const sheetOpen = newConnectionOpen || !!browsing;
  const [areaRef, areaWidth] = useElementWidth<HTMLDivElement>();
  const sheetWidth = newConnectionOpen ? NEW_SHEET_WIDTH : browsing ? Math.min(BROWSE_SHEET_MAX, areaWidth - 2 * SHEET_INSET) : 0;
  const sheetDocked = sheetOpen && areaWidth > 0 && areaWidth - sheetWidth - SHEET_INSET - SHEET_GAP - CONTENT_LEFT >= CONTENT_MIN;
  const formMeta = engineMeta(form.engine);

  return (
    <HubScreen background="glow">
      <WritePolicyDialog connection={connections.find((c) => c.id === writesFor) ?? null} onClose={() => setWritesFor(null)} onSave={props.onSaveWritePolicy} loadWrites={props.onLoadWrites} />
      <HubTopBar
        size="lg"
        crumbs={[
          { label: "DataHub", onClick: onClose },
          { label: "Connections", strong: true },
        ]}
        onClose={onClose}
      >
        <Spacer />
        <IconButton onClick={props.onRefresh} title="Refresh connections" disabled={busy}>
          <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} />
        </IconButton>
        <HubButton variant="gradient" onClick={() => startNew(form.engine)}>
          ＋ New connection
        </HubButton>
      </HubTopBar>

      <div ref={areaRef} className="relative min-h-0 flex-1">
        <div
          className="h-full overflow-y-auto pb-[26px] pl-11 pr-11 pt-8 transition-[padding]"
          style={sheetDocked ? { paddingRight: sheetWidth + SHEET_INSET + SHEET_GAP } : undefined}
        >
          <div className="flex flex-wrap items-baseline gap-3.5">
            <span className="font-display text-[26px] font-bold tracking-[-0.01em]">Connections</span>
            <span className="text-[12.5px] text-muted-foreground">{connections.length} active · tables become datasets in the library</span>
          </div>

          {connections.length === 0 ? (
            <div className="mt-[22px] rounded-[14px] border border-dashed border-border px-6 py-8 text-center text-[12.5px] text-muted-foreground">
              {busy ? "Loading connections…" : "No connections yet, pick a connector from the catalog below."}
            </div>
          ) : (
            <div className="mt-[22px] grid grid-cols-1 gap-4 lg:grid-cols-2">
              {connections.map((c, i) => {
                const meta = engineMeta(c.engine);
                const tables = connectionTableCount(c);
                const health = c.lastTestStatus;
                return (
                  <div
                    key={c.id}
                    className={cn(
                      "overflow-hidden rounded-[14px] border bg-gradient-to-b to-transparent to-60%",
                      browsingId === c.id ? "border-primary/50" : "border-border",
                      i % 2 === 0 ? "from-primary/[0.1]" : "from-accent/[0.09]",
                    )}
                  >
                    <div className="flex items-center gap-3 px-[17px] py-[15px]">
                      <TypeBadge label={meta.short} size={38} tone={i % 2 === 0 ? "accent" : "magenta"} />
                      <span className="flex min-w-0 flex-col gap-px">
                        <span className="truncate text-[14.5px] font-semibold">
                          {meta.label.split(" ").pop()} · {c.name}
                        </span>
                        <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                          {connectionSummary(c)} · {canWriteTo(c.engine) && c.writePolicy.mode !== "off" ? `pipeline writes: ${WRITE_MODE_INFO[c.writePolicy.mode].label.toLowerCase()}` : "read-only"}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[10.5px]",
                          health === "ok" ? "text-hub-success" : health === "failed" ? "text-hub-danger" : "text-muted-foreground",
                        )}
                      >
                        <Dot tone={health === "ok" ? "success" : health === "failed" ? "danger" : "neutral"} size={7} glow={health === "ok"} />
                        {health === "ok" ? "healthy" : health === "failed" ? "failing" : "untested"}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 border-t border-border/80 sm:grid-cols-4">
                      <CardStat value={tables === null ? "-" : tables.toLocaleString()} label="tables found" />
                      <CardStat value={props.importedCount(c.id).toLocaleString()} label="imported here" accent={props.importedCount(c.id) > 0} />
                      <CardStat value={c.lastTestedAt ? formatRelativeTime(c.lastTestedAt) : "never"} label="last checked" />
                      <CardStat value={health === "ok" && c.lastTestLatencyMs != null ? `${c.lastTestLatencyMs.toLocaleString()} ms` : "-"} label="latency" title={LATENCY_HINT} />
                    </div>
                    {!engineAvailable(c.engine) && (
                      <div className="border-t border-border/80 bg-muted/40 px-[17px] py-1.5 font-mono text-[10.5px] text-muted-foreground">
                        {WEBSITE_ONLY}: DLWAY Desktop does not connect to {meta.label} yet.
                      </div>
                    )}
                    {engineAvailable(c.engine) && health === "failed" && c.lastTestMessage && (
                      <div className="border-t border-hub-danger/30 bg-hub-danger/[0.06] px-[17px] py-1.5 font-mono text-[10.5px] text-hub-danger">{c.lastTestMessage}</div>
                    )}
                    <div className="flex items-center gap-3.5 border-t border-border/80 px-[17px] py-[11px]">
                      <HubButton variant="text" disabled={!engineAvailable(c.engine)} onClick={() => browse(c)}>
                        Browse tables →
                      </HubButton>
                      <button type="button" disabled={busy || !engineAvailable(c.engine)} onClick={() => void props.onTest(c.id)} className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
                        Test
                      </button>
                      {canWriteTo(c.engine) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setWritesFor(c.id)}
                          className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                          title="Let pipelines write to this connection, off until you turn it on"
                        >
                          Writes
                        </button>
                      )}
                      <button type="button" disabled={busy} onClick={() => props.onDelete(c.id)} className="text-xs text-muted-foreground hover:text-hub-danger disabled:opacity-50">
                        Delete
                      </button>
                      <span className="ml-auto truncate font-mono text-[10px] text-muted-foreground/70">{meta.desc}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {props.onAddCloudBucket && <CloudStorageConnections onAddBucket={props.onAddCloudBucket} />}
          {props.onAddCloudDrive && <CloudDriveAccounts onAdd={props.onAddCloudDrive} />}

          <div className="mb-4 mt-[34px] flex items-center gap-3">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground/80">catalog</span>
            <span className="h-px flex-1 bg-border" />
          </div>
          <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 lg:grid-cols-2">
            {ENGINE_ORDER.map((engine, i) => {
              const meta = engineMeta(engine);
              const available = engineAvailable(engine);
              return (
                <button
                  key={engine}
                  type="button"
                  disabled={!available}
                  onClick={() => startNew(engine)}
                  className={cn(
                    "group flex items-center gap-3 border-b border-border/60 px-1 py-3 text-left hover:bg-foreground/[0.02] disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-transparent",
                    newConnectionOpen && form.engine === engine && "bg-primary/[0.05]",
                  )}
                >
                  <TypeBadge label={meta.short} size={32} tone={i % 2 === 0 ? "accent" : "magenta"} />
                  <span className="flex min-w-0 flex-col gap-px">
                    <span className="text-[13px] font-semibold text-foreground/90">{meta.label}</span>
                    <span className="truncate font-mono text-[10px] text-muted-foreground">{meta.desc}</span>
                  </span>
                  {available ? (
                    <span className="ml-auto shrink-0 text-[11.5px] font-semibold text-primary opacity-80 group-hover:opacity-100">connect →</span>
                  ) : (
                    <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{WEBSITE_ONLY}</span>
                  )}
                </button>
              );
            })}
            <div className="flex items-center gap-3 px-1 py-3 text-muted-foreground">
              <span className="grid h-8 w-8 place-items-center rounded-[9px] border border-dashed border-foreground/25 text-[13px]">＋</span>
              <span className="text-[12.5px]">
                Need something else? <span className="font-semibold text-primary/80">Request a connector</span>
              </span>
            </div>
          </div>
        </div>

        {/* ── New connection sheet ── */}
        {newConnectionOpen && (
          <div className={cn(SHEET_CLASS, "w-[min(372px,calc(100%-48px))] gap-[13px] px-[26px] py-6")} style={SHEET_STYLE}>
            <div className="flex items-center gap-[11px]">
              <TypeBadge label={formMeta.short} size={36} />
              <span className="flex min-w-0 flex-col">
                <span className="font-display text-base font-semibold">New: {formMeta.label}</span>
                <span className="text-[10.5px] text-muted-foreground">secrets are encrypted before they&apos;re stored</span>
              </span>
              <button type="button" onClick={() => setNewConnectionOpen(false)} className="ml-auto text-muted-foreground hover:text-foreground" title="Close">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-[13px] overflow-y-auto px-1">
              <Field label="name">{input("name", `${formMeta.label} connection`)}</Field>
              <Field label="privacy level">
                <select value={form.privacy} onChange={(e) => update("privacy", e.target.value as PrivacyLevel)} title={PRIVACY_INFO[form.privacy].description} className={cn(hubInputClass, "bg-background")}>
                  {PRIVACY_LEVELS.map((l) => (
                    <option key={l} value={l}>
                      {PRIVACY_INFO[l].label}
                    </option>
                  ))}
                </select>
              </Field>

              {SQL_ENGINES.has(form.engine) && form.engine !== "snowflake" && (
                <div className="flex gap-[9px]">
                  <Field label="host" className="flex-1">
                    {input("host", "db.internal.example.com")}
                  </Field>
                  <Field label="port" className="w-[88px]">
                    {input("port")}
                  </Field>
                </div>
              )}

              {form.engine === "snowflake" && (
                <>
                  <Field label="account">{input("account", "xy12345.eu-west-1")}</Field>
                  <div className="flex gap-[9px]">
                    <Field label="warehouse" className="flex-1">
                      {input("warehouse")}
                    </Field>
                    <Field label="role" className="flex-1">
                      {input("role")}
                    </Field>
                  </div>
                </>
              )}

              {form.engine === "bigquery" && (
                <>
                  <Field label="project id">{input("projectId")}</Field>
                  <div className="flex gap-[9px]">
                    <Field label="dataset" className="flex-1">
                      {input("dataset")}
                    </Field>
                    <Field label="location" className="w-[110px]">
                      {input("location", "US")}
                    </Field>
                  </div>
                  <Field label="service account json">
                    <textarea value={form.serviceAccountJson} onChange={(e) => update("serviceAccountJson", e.target.value)} rows={4} className={cn(hubInputClass, "resize-none bg-background")} />
                  </Field>
                </>
              )}

              {SQL_ENGINES.has(form.engine) && (
                <>
                  <div className="flex gap-[9px]">
                    <Field label="database" className="flex-1">
                      {input("database")}
                    </Field>
                    <Field label="schema" className="flex-1">
                      {input("schema")}
                    </Field>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <FieldLabel>auth</FieldLabel>
                    <div className="flex flex-wrap gap-[5px]">
                      <Pill size="sm" active={sqlAuth === "password"} onClick={() => setSqlAuth("password")}>
                        password
                      </Pill>
                      <Pill size="sm" active={sqlAuth === "connectionString"} onClick={() => setSqlAuth("connectionString")}>
                        connection string
                      </Pill>
                      <Pill size="sm" disabled title="IAM auth isn't supported by this connector yet">
                        IAM
                      </Pill>
                      <Pill size="sm" disabled title="SSH tunnels aren't supported yet">
                        SSH tunnel
                      </Pill>
                    </div>
                  </div>
                  {sqlAuth === "password" ? (
                    <div className="flex gap-[9px]">
                      <Field label="user" className="flex-1">
                        {input("username")}
                      </Field>
                      <Field label="password" className="flex-1">
                        {input("password", undefined, "password")}
                      </Field>
                    </div>
                  ) : (
                    <Field label="connection string">
                      <textarea
                        value={form.connectionString}
                        onChange={(e) => update("connectionString", e.target.value)}
                        rows={3}
                        placeholder={form.engine === "mysql" ? "mysql://user:pass@host:3306/db" : "postgres://user:pass@host:5432/db"}
                        className={cn(hubInputClass, "resize-none bg-background")}
                      />
                    </Field>
                  )}
                  {form.engine === "snowflake" && (
                    <Field label="private key (optional)">
                      <textarea value={form.privateKey} onChange={(e) => update("privateKey", e.target.value)} rows={3} className={cn(hubInputClass, "resize-none bg-background")} />
                    </Field>
                  )}
                </>
              )}

              {form.engine === "sqlite" && (
                <>
                  <Field label="database file">{input("database", "C:\\data\\shop.sqlite")}</Field>
                  <span className="text-[11px] text-muted-foreground">The full path of a SQLite file on this computer. DLWAY opens it read-only.</span>
                </>
              )}

              {form.engine === "http" && (
                <>
                  <Field label="base url">{input("baseUrl", "https://api.example.com/items")}</Field>
                  <Field label="records path (optional)">{input("recordsPath", "data.items")}</Field>
                  <div className="flex flex-col gap-1.5">
                    <FieldLabel>pagination</FieldLabel>
                    <div className="flex gap-[5px]">
                      {(["none", "offset", "page"] as const).map((p) => (
                        <Pill key={p} size="sm" active={form.paginationStrategy === p} onClick={() => update("paginationStrategy", p)}>
                          {p}
                        </Pill>
                      ))}
                    </div>
                  </div>
                  {form.paginationStrategy !== "none" && (
                    <div className="flex gap-[9px]">
                      <Field label={form.paginationStrategy === "page" ? "page param" : "offset param"} className="flex-1">
                        {input("pageParam", form.paginationStrategy)}
                      </Field>
                      <Field label="limit param" className="flex-1">
                        {input("limitParam", "limit")}
                      </Field>
                    </div>
                  )}
                  <div className="flex flex-col gap-1.5">
                    <FieldLabel>auth</FieldLabel>
                    <div className="flex gap-[5px]">
                      {(["none", "bearer", "header", "basic"] as HttpAuthMode[]).map((mode) => (
                        <Pill key={mode} size="sm" active={form.authMode === mode} onClick={() => update("authMode", mode)}>
                          {mode}
                        </Pill>
                      ))}
                    </div>
                  </div>
                  {form.authMode === "header" && <Field label="header name">{input("headerName", "X-API-Key")}</Field>}
                  {form.authMode === "basic" ? (
                    <div className="flex gap-[9px]">
                      <Field label="user" className="flex-1">
                        {input("username")}
                      </Field>
                      <Field label="password" className="flex-1">
                        {input("password", undefined, "password")}
                      </Field>
                    </div>
                  ) : (
                    (form.authMode === "bearer" || form.authMode === "header") && <Field label="token">{input("token", undefined, "password")}</Field>
                  )}
                </>
              )}

              {form.engine === "vector" && (
                <>
                  <div className="flex flex-col gap-1.5">
                    <FieldLabel>provider</FieldLabel>
                    <div className="flex gap-[5px]">
                      {(["qdrant", "chroma", "pinecone"] as VectorProvider[]).map((p) => (
                        <Pill key={p} size="sm" active={form.vectorProvider === p} onClick={() => update("vectorProvider", p)}>
                          {p}
                        </Pill>
                      ))}
                    </div>
                  </div>
                  <Field label={form.vectorProvider === "pinecone" ? "index host url" : "base url"}>
                    {input("baseUrl", form.vectorProvider === "pinecone" ? "https://…svc.pinecone.io" : "http://localhost:6333")}
                  </Field>
                  {form.vectorProvider === "pinecone" ? <Field label="namespace (optional)">{input("namespace")}</Field> : <Field label="collection (optional)">{input("collection")}</Field>}
                  <Field label="api key">{input("token", undefined, "password")}</Field>
                </>
              )}

              <div className="flex flex-col gap-2">
                {form.engine !== "http" && form.engine !== "vector" && form.engine !== "sqlite" && (
                  <span className="flex items-center gap-2 text-[11.5px] text-foreground/80">
                    <Toggle checked={form.ssl} onChange={(v) => update("ssl", v)} label="SSL" /> SSL
                  </span>
                )}
                {canWriteTo(form.engine) && (
                  <span className="text-[11px] text-muted-foreground">
                    Pipelines can read from this connection. To let them write too, use the Writes button on the saved connection. It is off until you turn it on.
                  </span>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <FieldLabel>import mode</FieldLabel>
                <div className="flex gap-[5px]">
                  <Pill size="sm" active={sqlOpen} onClick={() => setSqlOpen((v) => !v)}>
                SQL
              </Pill>
              <Pill size="sm" active={importMode === "live"} onClick={() => setImportMode("live")}>
                    live · streams from source                  </Pill>
                  <Pill size="sm" active={importMode === "snapshot"} onClick={() => setImportMode("snapshot")}>
                    snapshot
                  </Pill>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-[9px]">
              {status && busy && <span className="font-mono text-[11px] text-muted-foreground">{status}</span>}
              <div className="flex gap-2">
                <HubButton variant="outline" size="lg" className="px-[15px] text-xs" onClick={() => setNewConnectionOpen(false)}>
                  Cancel
                </HubButton>
                <HubButton variant="gradient" size="lg" busy={busy} disabled={busy} className="flex-1 text-xs shadow-[0_8px_22px_hsl(var(--primary)/0.35)]" onClick={() => void saveAndBrowse()}>
                  Save, test &amp; browse tables →
                </HubButton>
              </div>
              <span className="text-[10.5px] leading-[1.55] text-muted-foreground">
                Pick tables after connecting. Each becomes a dataset: live (reads stream from the source) or snapshot (rows copied and versioned).
              </span>
            </div>
          </div>
        )}

        {/* ── Browse tables sheet ── */}
        {browsing && !newConnectionOpen && (
          <div className={cn(SHEET_CLASS, "w-[min(820px,calc(100%-48px))]")} style={SHEET_STYLE}>
            <div className="flex items-center gap-[11px] border-b border-border px-5 py-3.5">
              <TypeBadge label={engineMeta(browsing.engine).short} size={34} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-display text-[15px] font-semibold">{browsing.name}</span>
                <span className="truncate font-mono text-[10.5px] text-muted-foreground">{connectionSummary(browsing)}</span>
              </span>
              <Spacer />
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground" title={PRIVACY_INFO[parsePrivacy(browsing.config?.privacy) ?? DEFAULT_PRIVACY].description}>
                privacy
                <select
                  aria-label="Privacy level of this connection"
                  value={parsePrivacy(browsing.config?.privacy) ?? DEFAULT_PRIVACY}
                  onChange={(e) => void props.onSaveConnectionPrivacy(browsing.id, e.target.value as PrivacyLevel)}
                  className="rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground"
                >
                  {PRIVACY_LEVELS.map((l) => (
                    <option key={l} value={l}>
                      {PRIVACY_INFO[l].label}
                    </option>
                  ))}
                </select>
              </label>
              <Pill size="sm" active={importMode === "live"} onClick={() => setImportMode("live")}>
                live              </Pill>
              <Pill size="sm" active={importMode === "snapshot"} onClick={() => setImportMode("snapshot")}>
                snapshot
              </Pill>
              <IconButton onClick={() => props.onRefreshSchema(browsing.id)} disabled={busy} title="Re-discover tables">
                <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} />
              </IconButton>
              <button type="button" onClick={() => setBrowsingId(null)} className="text-muted-foreground hover:text-foreground" title="Close">
                <X className="h-4 w-4" />
              </button>
            </div>

            {browsing.lastTestStatus && (
              <div className="border-b border-border px-5 py-2">
                {browsing.lastTestStatus === "ok" ? (
                  <Callout tone="success">
                    Connection OK{browsing.lastTestedAt ? ` · checked ${formatRelativeTime(browsing.lastTestedAt)}` : ""}
                    {browsing.lastTestLatencyMs != null ? ` · ${browsing.lastTestLatencyMs.toLocaleString()} ms ${IN_DESKTOP ? (browsing.engine === "sqlite" ? "to open the file" : "from this computer") : "from the DLWAY server"}` : ""}
                  </Callout>
                ) : (
                  <Callout tone="danger">{browsing.lastTestMessage ?? "The last connection test failed."}</Callout>
                )}
              </div>
            )}

            {props.selectedConnectionId !== browsing.id || (!props.schema && busy) ? (
              <LoadingMessage>Discovering tables…</LoadingMessage>
            ) : !props.schema ? (
              <CenterMessage>
                No schema loaded yet:{" "}
                <button type="button" onClick={() => props.onRefreshSchema(browsing.id)} className="text-primary hover:underline">
                  discover tables
                </button>
              </CenterMessage>
            ) : (
              <div className="flex min-h-0 flex-1">
                <div className="flex w-[270px] shrink-0 flex-col gap-2 overflow-y-auto border-r border-border p-3">
                  {props.schema.schemas.map((schema) => (
                    <div key={`${schema.database ?? ""}:${schema.name}`} className="flex flex-col gap-0.5">
                      <SectionLabel className="px-1.5 pb-1 pt-1.5">{schema.database ? `${schema.database}.${schema.name}` : schema.name}</SectionLabel>
                      {schema.tables.map((table) => {
                        const selected = props.selectedTable && tableDisplayName(props.selectedTable.ref) === tableDisplayName(table.ref);
                        const done = props.isImported(browsing.id, table, importMode);
                        return (
                          <button
                            key={tableDisplayName(table.ref)}
                            type="button"
                            onClick={() => props.onPreviewTable(browsing.id, table)}
                            className={cn(
                              "flex items-center gap-2 rounded-[7px] px-2 py-[5px] text-left",
                              selected ? "bg-primary/[0.12] text-primary" : "text-foreground/80 hover:bg-foreground/[0.04]",
                            )}
                          >
                            <span className="min-w-0 truncate font-mono text-[11.5px]">{table.ref.name}</span>
                            <span className="font-mono text-[9.5px] uppercase text-muted-foreground/70">{table.ref.kind}</span>
                            <span className="flex-1" />
                            {done ? (
                              <span className="text-[11px] text-hub-success">✓</span>
                            ) : (
                              table.rowCountEstimate != null && <span className="font-mono text-[10px] text-muted-foreground">{formatCompact(table.rowCountEstimate)}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                  {props.schema.schemas.every((s) => s.tables.length === 0) && <span className="px-1.5 text-xs text-muted-foreground">No tables visible to this user.</span>}
                </div>

                <div className="flex min-w-0 flex-1 flex-col">
                  {sqlOpen ? (
                    <SqlPanel
                      connection={browsing}
                      table={props.selectedTable?.ref ?? null}
                      columns={props.preview?.columns ?? null}
                      onRun={(body) => props.onRunSql(browsing.id, body)}
                      onSaveAsDataset={(name, headers, rows) => props.onSaveQueryAsDataset(browsing.id, name, headers, rows)}
                      onOpenDataset={props.onOpenDataset}
                    />
                  ) : !props.selectedTable ? (
                    <CenterMessage>Pick a table to preview its rows.</CenterMessage>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-2.5">
                        <span className="truncate font-mono text-[13px] font-semibold">{tableDisplayName(props.selectedTable.ref)}</span>
                        {props.preview && (
                          <span className="font-mono text-[10.5px] text-muted-foreground">
                            {props.preview.headers.length} columns{props.preview.rowCountEstimate != null ? ` · ~${formatCompact(props.preview.rowCountEstimate)} rows` : ""}
                          </span>
                        )}
                        <Spacer />
                        {(() => {
                          const table = props.selectedTable!;
                          const key = databaseTableKey(browsing.id, table.ref, importMode);
                          if (props.isImported(browsing.id, table, importMode)) {
                            return imported?.key === key ? (
                              <HubButton variant="solid" size="sm" onClick={() => props.onOpenDataset(imported.datasetId)}>
                                Open dataset →
                              </HubButton>
                            ) : (
                              <span className="text-[11.5px] text-hub-success">✓ imported</span>
                            );
                          }
                          return (
                            <HubButton
                              variant="gradient"
                              size="sm"
                              busy={busy}
                              disabled={busy}
                              onClick={() =>
                                void props.onImportTable(browsing.id, table, importMode).then((datasetId) => {
                                  if (datasetId) setImported({ key, datasetId });
                                })
                              }
                            >
                              Import as {importMode === "live" ? "live" : "snapshot"} dataset
                            </HubButton>
                          );
                        })()}
                      </div>
                      {!props.preview ? (
                        <LoadingMessage>Loading preview…</LoadingMessage>
                      ) : (
                        <div className="min-h-0 flex-1 overflow-auto">
                          <table className="w-full border-collapse font-mono text-[11px]">
                            <thead className="sticky top-0 z-10 bg-popover">
                              <tr>
                                <th className="border-b border-border px-3 py-1.5 text-left font-normal text-muted-foreground/70">#</th>
                                {props.preview.headers.map((h) => (
                                  <th key={h} className="whitespace-nowrap border-b border-border px-3 py-1.5 text-left font-semibold">
                                    {h}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {props.preview.rows.slice(0, 100).map((row, ri) => (
                                <tr key={ri} className="border-b border-border/45 hover:bg-foreground/[0.03]">
                                  <td className="px-3 py-1 text-muted-foreground/60">{ri + 1}</td>
                                  {row.map((cell, ci) => (
                                    <td key={ci} className="max-w-[220px] truncate whitespace-nowrap px-3 py-1 text-foreground/80">
                                      {String(cell)}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
            <div className="flex items-center gap-2 border-t border-border px-5 py-2 font-mono text-[10.5px] text-muted-foreground">
              {busy && <RefreshCw className="h-3 w-3 animate-spin" />}
              <span className="truncate">{status || "ready"}</span>
              <Spacer />
              <span>{importMode === "live" ? "live: reads stream from the source" : "snapshot: rows are copied and versioned"}</span>
            </div>
          </div>
        )}
      </div>
    </HubScreen>
  );
}

function CardStat({ value, label, accent, title }: { value: string; label: string; accent?: boolean; title?: string }) {
  return (
    <span title={title} className="flex min-w-0 flex-col gap-px border-l border-border/80 px-[17px] py-[11px] first:border-l-0">
      <span className={cn("truncate font-mono text-sm", accent ? "text-primary" : "text-foreground/90")}>{value}</span>
      <span className="truncate font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">{label}</span>
    </span>
  );
}
