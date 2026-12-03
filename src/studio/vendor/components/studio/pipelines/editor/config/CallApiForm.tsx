"use client";
// The settings of "Read from an API": the connector (pasted, chosen from a file or taken from the ones kept in this browser), the table to read, the values it asks for, and — for a key or a token — the name of a secret kept in this
// browser. The pipeline holds the connector and the names, never the secrets themselves.
import { useEffect, useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ConnectorError, connectorToJson, parseConnector, type ConnectorDefinition } from "@/lib/connectors/definition";
import { callApiProblems, type CallApiAdapterConfig } from "@/lib/pipelines/adapters/callApiAdapter";
import { secretNames, writeSecret } from "@/lib/pipelines/data/secrets";
import { OutputDatasetSection } from "./OutputDatasetSection";

const STORE = "dlway:connectors";
function savedConnectors(): ConnectorDefinition[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.flatMap((r) => { try { return [parseConnector(JSON.stringify(r))]; } catch { return []; } }) : [];
  } catch {
    return [];
  }
}

const EMPTY: ConnectorDefinition = { schema: "dlway-connector/1", id: "", name: "", version: "1", baseUrl: "", tables: [] };

export function CallApiForm({ config, update }: { config: CallApiAdapterConfig; update: (config: CallApiAdapterConfig) => void }) {
  const id = useId();
  const [text, setText] = useState(() => (config.connector.baseUrl ? connectorToJson(config.connector) : ""));
  const [saved, setSaved] = useState<ConnectorDefinition[]>([]);
  const [names, setNames] = useState<string[]>([]);
  const [newSecret, setNewSecret] = useState({ name: "", value: "" });
  const [secretProblem, setSecretProblem] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the connectors kept in this browser, read post-mount
  useEffect(() => setSaved(savedConnectors()), []);
  useEffect(() => { void secretNames(config.projectId).then(setNames); }, [config.projectId]);

  const parsed = useMemo((): { problems: string[] } | null => {
    if (text.trim() === "") return null;
    try {
      parseConnector(text);
      return { problems: [] };
    } catch (err) {
      return { problems: err instanceof ConnectorError ? err.problems : [err instanceof Error ? err.message : String(err)] };
    }
  }, [text]);
  const connector = config.connector.baseUrl ? config.connector : null;
  const problems = connector ? callApiProblems(config) : [];
  const chooseConnector = (def: ConnectorDefinition) => {
    setText(connectorToJson(def));
    update({ ...config, connector: def, table: def.tables[0]?.name ?? "", params: {}, secrets: {} });
  };

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Reads a table from a web API — a REST service, a SharePoint list, a rates feed that wants a key — each run, and publishes it as the next version of a dataset, but only when the rows changed since the last successful run. The connector file only
        describes a request: nothing in it is run.
      </p>
      <div className="space-y-1">
        <Label htmlFor={`${id}-connector`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Connector</Label>
        <div className="flex flex-wrap items-center gap-2">
          {saved.length > 0 && (
            <select aria-label="Connector kept in this browser" className="h-8 rounded-md border border-border bg-background px-1 text-xs" value="" onChange={(e) => { const def = saved.find((s) => s.id === e.target.value); if (def) chooseConnector(def); }}>
              <option value="">Kept in this browser…</option>
              {saved.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          <label className="cursor-pointer rounded-md border border-border px-2 py-1 text-xs hover:bg-muted/50">
            Choose a file…
            <input type="file" accept="application/json,.json" className="hidden" onChange={(e) => void e.target.files?.[0]?.text().then((t) => { setText(t); try { chooseConnector(parseConnector(t)); } catch { /* the problems are listed below */ } })} />
          </label>
        </div>
        <textarea id={`${id}-connector`} value={text} rows={5} spellCheck={false} aria-label="Connector file" placeholder={'{ "schema": "dlway-connector/1", "id": "…", … }'} className="w-full rounded-md border border-border bg-background p-2 font-mono text-[11px]"
          onChange={(e) => { setText(e.target.value); try { chooseConnector(parseConnector(e.target.value)); } catch { if (e.target.value.trim() === "") update({ ...config, connector: EMPTY, table: "" }); } }} />
        {parsed && parsed.problems.length > 0 && <ul className="list-disc pl-4 text-[11px] text-destructive">{parsed.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      </div>

      {connector && (
        <>
          <div className="space-y-1">
            <Label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Table</Label>
            <select aria-label="Table" className="h-8 w-full rounded-md border border-border bg-background px-1 text-xs" value={config.table} onChange={(e) => update({ ...config, table: e.target.value })}>
              {connector.tables.map((t) => <option key={t.name} value={t.name}>{t.label ?? t.name}</option>)}
            </select>
          </div>
          {(connector.params ?? []).map((p) => (
            <div key={p.name} className="space-y-1" title={p.description}>
              <Label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{p.label ?? p.name}{p.required ? " *" : ""}</Label>
              {p.type === "secret" ? (
                <select aria-label={`Secret for ${p.label ?? p.name}`} className="h-8 w-full rounded-md border border-border bg-background px-1 text-xs" value={config.secrets?.[p.name] ?? ""} onChange={(e) => update({ ...config, secrets: { ...(config.secrets ?? {}), [p.name]: e.target.value } })}>
                  <option value="">{names.length === 0 ? "Add a secret below" : "Choose the secret…"}</option>
                  {names.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              ) : p.type === "choice" ? (
                <select aria-label={p.label ?? p.name} className="h-8 w-full rounded-md border border-border bg-background px-1 text-xs" value={String(config.params?.[p.name] ?? p.default ?? "")} onChange={(e) => update({ ...config, params: { ...(config.params ?? {}), [p.name]: e.target.value } })}>
                  {(p.choices ?? []).map((c) => <option key={c}>{c}</option>)}
                </select>
              ) : (
                <Input aria-label={p.label ?? p.name} className="h-8 text-xs" type={p.type === "number" ? "number" : p.type === "date" ? "date" : "text"} value={String(config.params?.[p.name] ?? "")} placeholder={p.default !== undefined ? String(p.default) : ""} onChange={(e) => update({ ...config, params: { ...(config.params ?? {}), [p.name]: p.type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value } })} />
              )}
            </div>
          ))}
          {(connector.params ?? []).some((p) => p.type === "secret") && (
            <div className="space-y-1 rounded-md border border-dashed border-border p-2">
              <Label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Keep a secret in this browser</Label>
              <div className="flex gap-1.5">
                <Input aria-label="Secret name" className="h-8 text-xs" placeholder="name, e.g. fx-key" value={newSecret.name} onChange={(e) => setNewSecret((s) => ({ ...s, name: e.target.value }))} />
                <Input aria-label="Secret value" className="h-8 text-xs" type="password" autoComplete="off" placeholder="the key or token" value={newSecret.value} onChange={(e) => setNewSecret((s) => ({ ...s, value: e.target.value }))} />
                <button type="button" className="rounded-md border border-border px-2 text-xs hover:bg-muted/50" disabled={!newSecret.name || !newSecret.value} onClick={() => {
                  void writeSecret(config.projectId, newSecret.name, newSecret.value).then(() => { setNewSecret({ name: "", value: "" }); setSecretProblem(null); return secretNames(config.projectId).then(setNames); }).catch((err: Error) => setSecretProblem(err.message));
                }}>Keep</button>
              </div>
              {secretProblem && <p className="text-[11px] text-destructive">{secretProblem}</p>}
              <p className="text-[10px] text-muted-foreground">The pipeline holds the name only. The value stays in this browser and is not part of anything exported.</p>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor={`${id}-max`} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Most records to read</Label>
            <Input id={`${id}-max`} className="h-8 text-xs" type="number" min={1} value={config.maxRecords ?? ""} placeholder="all of them" onChange={(e) => update({ ...config, maxRecords: e.target.value === "" ? undefined : Math.max(1, Math.round(Number(e.target.value))) })} />
          </div>
          {problems.map((p) => <p key={p} className="text-[11px] text-destructive">{p}</p>)}
        </>
      )}

      <div className="space-y-2">
        <Label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">When the rows haven&rsquo;t changed</Label>
        <RadioGroup value={config.whenUnchanged ?? "skip"} onValueChange={(v) => update({ ...config, whenUnchanged: v === "pass" ? "pass" : undefined })}>
          <div className="flex items-center gap-2"><RadioGroupItem value="skip" id={`${id}-skip`} /><Label htmlFor={`${id}-skip`} className="text-xs font-normal">Skip the steps after it</Label></div>
          <div className="flex items-center gap-2"><RadioGroupItem value="pass" id={`${id}-pass`} /><Label htmlFor={`${id}-pass`} className="text-xs font-normal">Hand on the version it delivered last time</Label></div>
        </RadioGroup>
        <button type="button" className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted/50" onClick={() => update({ ...config, restartToken: (config.restartToken ?? 0) + 1 })}>Publish again on the next run, even if unchanged</button>
        {(config.restartToken ?? 0) > 0 && <p className="text-[10px] text-muted-foreground">Requested, it takes effect on the next run.</p>}
      </div>
      <OutputDatasetSection value={config.output} onChange={(output) => update({ ...config, output })} excludeDatasetIds={[]} defaultNameHint="<connector name> · <table>" />
    </>
  );
}
