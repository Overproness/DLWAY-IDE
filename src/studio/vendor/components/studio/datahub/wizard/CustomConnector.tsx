"use client";

// The Add-data wizard's "Custom connector" source: a connector file (JSON, lib/connectors/definition.ts) is pasted or chosen, checked, and run for the table and the values the person picks; the rows are previewed and then added as
// a typed Parquet file. Connectors the person has used can be kept in this browser. Nothing in a connector file is executed: it only describes a request.
import { useEffect, useMemo, useState } from "react";
import { createEngine } from "@/lib/dataHub/engine";
import { dataFrameToParquet } from "@/lib/dataHub/engine/dataFrameToParquet";
import { ConnectorError, connectorToJson, parseConnector, type ConnectorDefinition } from "@/lib/connectors/definition";
import { runConnectorTable, type ParamValues } from "@/lib/connectors/runtime";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { cn } from "@/lib/utils";
import { Callout, FieldLabel, HubButton, Panel, Spacer, hubSelectClass } from "../ui/hub";

const STORE = "dlway:connectors";

function loadSaved(): ConnectorDefinition[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.flatMap((r) => { try { return [parseConnector(JSON.stringify(r))]; } catch { return []; } }) : [];
  } catch {
    return [];
  }
}
function saveAll(list: ConnectorDefinition[]): void {
  try {
    localStorage.setItem(STORE, JSON.stringify(list));
  } catch {
    // kept for this session only
  }
}

export function CustomConnector({ onCreate }: { onCreate: (file: File) => void }) {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState<ConnectorDefinition[]>([]);
  const [table, setTable] = useState("");
  const [values, setValues] = useState<ParamValues>({});
  const [preview, setPreview] = useState<DataFrame | null>(null);
  const [busy, setBusy] = useState<"preview" | "add" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the connectors kept in this browser, read post-mount
  useEffect(() => setSaved(loadSaved()), []);

  const parsed = useMemo((): { def: ConnectorDefinition } | { errors: string[] } | null => {
    if (text.trim() === "") return null;
    try {
      return { def: parseConnector(text) };
    } catch (err) {
      return { errors: err instanceof ConnectorError ? err.problems : [err instanceof Error ? err.message : String(err)] };
    }
  }, [text]);
  const def = parsed && "def" in parsed ? parsed.def : null;
  const chosenTable = def ? (def.tables.find((t) => t.name === table) ?? def.tables[0]) : null;

  const run = async (limit: number | undefined): Promise<DataFrame> => {
    const result = await runConnectorTable(def!, chosenTable!.name, values, { maxRecords: limit });
    return result.df;
  };

  const doPreview = async () => {
    setBusy("preview");
    setProblem(null);
    try {
      setPreview(await run(50));
    } catch (err) {
      setPreview(null);
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    setBusy("add");
    setProblem(null);
    try {
      const df = await run(undefined);
      const engine = await createEngine();
      try {
        const written = await dataFrameToParquet(engine, df);
        onCreate(new File([written.bytes as BlobPart], `${def!.id}-${chosenTable!.name}.parquet`, { type: "application/vnd.apache.parquet" }));
      } finally {
        await engine.close().catch(() => {});
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel className="flex flex-col gap-2.5 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <FieldLabel>connector</FieldLabel>
        {saved.length > 0 && (
          <select aria-label="Saved connectors" className={cn(hubSelectClass, "py-1 text-xs")} value="" onChange={(e) => e.target.value && setText(connectorToJson(saved.find((s) => s.id === e.target.value)!))}>
            <option value="">Saved in this browser…</option>
            {saved.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} {s.version}
              </option>
            ))}
          </select>
        )}
        <label className="cursor-pointer rounded-md border border-border px-2 py-1 text-xs hover:bg-accent">
          Choose a file…
          <input type="file" accept="application/json,.json" className="hidden" onChange={(e) => void e.target.files?.[0]?.text().then(setText)} />
        </label>
        <Spacer />
        {def && (
          <HubButton
            variant="text"
            size="sm"
            onClick={() => {
              const next = [...saved.filter((s) => s.id !== def.id), def];
              setSaved(next);
              saveAll(next);
            }}
          >
            Keep in this browser
          </HubButton>
        )}
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} spellCheck={false} aria-label="Connector file" placeholder={'{ "schema": "dlway-connector/1", "id": "…", … }'} className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary/60" />
      {parsed && "errors" in parsed && (
        <Callout tone="danger">
          <ul className="list-disc pl-4">
            {parsed.errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </Callout>
      )}
      {def && chosenTable && (
        <>
          <div className="text-[12px]">
            <span className="font-semibold">{def.name}</span> <span className="text-muted-foreground">v{def.version}{def.author ? ` · ${def.author}` : ""}</span>
            {def.description && <p className="text-muted-foreground">{def.description}</p>}
            <p className="text-[11px] text-muted-foreground">Reads from {new URL(def.baseUrl.replace(/\{[^}]+\}/g, "x")).hostname}. The file only describes a request: no code in it is run.</p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <FieldLabel>table</FieldLabel>
              <select value={chosenTable.name} onChange={(e) => (setTable(e.target.value), setPreview(null))} className={cn(hubSelectClass, "py-1 text-xs")}>
                {def.tables.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.label ?? t.name}
                  </option>
                ))}
              </select>
            </label>
            {(def.params ?? []).map((p) => (
              <label key={p.name} className="flex flex-col gap-1" title={p.description}>
                <FieldLabel>
                  {p.label ?? p.name}
                  {p.required ? " *" : ""}
                </FieldLabel>
                {p.type === "choice" ? (
                  <select value={String(values[p.name] ?? p.default ?? "")} onChange={(e) => setValues((v) => ({ ...v, [p.name]: e.target.value }))} className={cn(hubSelectClass, "py-1 text-xs")}>
                    {(p.choices ?? []).map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={p.type === "secret" ? "password" : p.type === "number" ? "number" : p.type === "date" ? "date" : "text"}
                    autoComplete="off"
                    value={String(values[p.name] ?? "")}
                    placeholder={p.default !== undefined ? String(p.default) : ""}
                    onChange={(e) => setValues((v) => ({ ...v, [p.name]: e.target.value }))}
                    className={cn(hubSelectClass, "w-40 py-1 text-xs")}
                  />
                )}
              </label>
            ))}
          </div>
          {preview && (
            <div className="max-h-44 overflow-auto rounded-lg border border-border">
              <div className="border-b border-border bg-muted px-2 py-1 text-[11px] text-muted-foreground">First {preview.rowCount.toLocaleString()} rows</div>
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr>
                    {preview.columns.map((c) => (
                      <th key={c.name} className="border-b border-border px-2 py-1 text-left font-medium">
                        {c.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: Math.min(preview.rowCount, 8) }, (_, r) => (
                    <tr key={r}>
                      {preview.columns.map((c) => (
                        <td key={c.name} className="border-b border-border/50 px-2 py-0.5">
                          {c.values[r] === null ? "" : String(c.values[r])}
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
      {problem && <Callout tone="danger">{problem}</Callout>}
      <div className="flex justify-end gap-2">
        <HubButton variant="outline" busy={busy === "preview"} disabled={!def || busy !== null} onClick={() => void doPreview()}>
          Preview
        </HubButton>
        <HubButton variant="gradient" busy={busy === "add"} disabled={!def || busy !== null} onClick={() => void add()}>
          Fetch and add as table
        </HubButton>
      </div>
    </Panel>
  );
}
