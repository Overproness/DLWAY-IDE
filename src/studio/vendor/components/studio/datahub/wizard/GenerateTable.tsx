"use client";

// The Add-data wizard's "Make a table" source: a blank table with columns and types chosen (to be filled by pasting or appending rows), or a table of random data drawn from named distributions with a seed.
// Both are written as a typed Parquet file, so a column keeps its type even when it has no rows yet.
import { useMemo, useState } from "react";
import { createEngine } from "@/lib/dataHub/engine";
import { dataFrameToParquet } from "@/lib/dataHub/engine/dataFrameToParquet";
import { BLANK_TABLE_EXAMPLE, MAX_GENERATED_ROWS, RANDOM_TABLE_EXAMPLE, blankTable, generateFromText, parseBlankSchema } from "@/lib/dataHub/generate/tableGenerator";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { cn } from "@/lib/utils";
import { Callout, FieldLabel, HubButton, Panel, Spacer, hubSelectClass } from "../ui/hub";

type Mode = "random" | "blank";

export function GenerateTable({ onCreate }: { onCreate: (file: File) => void }) {
  const [mode, setMode] = useState<Mode>("random");
  const [name, setName] = useState("");
  const [randomText, setRandomText] = useState(RANDOM_TABLE_EXAMPLE);
  const [blankText, setBlankText] = useState(BLANK_TABLE_EXAMPLE);
  const [rows, setRows] = useState(100);
  const [blankRows, setBlankRows] = useState(0);
  const [seed, setSeed] = useState(1);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  // The table as it would be made, so a mistake is shown on its line before anything is added.
  const built = useMemo((): { df: DataFrame } | { error: string } => {
    try {
      return { df: mode === "random" ? generateFromText(randomText, Math.min(rows, 50), seed) : blankTable(parseBlankSchema(blankText), Math.min(blankRows, 5)) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }, [mode, randomText, blankText, rows, blankRows, seed]);

  const add = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const df = mode === "random" ? generateFromText(randomText, rows, seed) : blankTable(parseBlankSchema(blankText), blankRows);
      const engine = await createEngine();
      try {
        const written = await dataFrameToParquet(engine, df);
        const base = (name.trim() || (mode === "random" ? "random-data" : "blank-table")).replace(/\.parquet$/i, "");
        onCreate(new File([written.bytes as BlobPart], `${base}.parquet`, { type: "application/vnd.apache.parquet" }));
      } finally {
        await engine.close().catch(() => {});
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel className="flex flex-col gap-2.5 p-4">
      <div className="flex items-center gap-2">
        {(["random", "blank"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            aria-pressed={mode === m}
            className={cn("rounded-full border px-3 py-1 text-xs", mode === m ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground")}
          >
            {m === "random" ? "Random data" : "Blank table"}
          </button>
        ))}
        <Spacer />
        <FieldLabel>table name</FieldLabel>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={mode === "random" ? "random-data" : "blank-table"} className={cn(hubSelectClass, "w-44 py-1 text-xs")} />
      </div>
      <span className="text-[11.5px] text-muted-foreground">
        {mode === "random"
          ? "One column to a line: name: distribution(arguments), with an optional “round 2” and “missing 5%”. Distributions: sequence, integer, uniform, normal, lognormal, exponential, poisson, bernoulli, boolean, choice, date, text, constant."
          : "One column to a line: name: type, where the type is text, whole number, number, true/false or date."}
      </span>
      <textarea
        value={mode === "random" ? randomText : blankText}
        onChange={(e) => (mode === "random" ? setRandomText(e.target.value) : setBlankText(e.target.value))}
        rows={8}
        spellCheck={false}
        aria-label={mode === "random" ? "Random columns" : "Blank table columns"}
        className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary/60"
      />
      <div className="flex flex-wrap items-center gap-3">
        {mode === "random" ? (
          <>
            <FieldLabel>rows</FieldLabel>
            <input type="number" min={1} max={MAX_GENERATED_ROWS} value={rows} onChange={(e) => setRows(Math.max(1, Math.min(MAX_GENERATED_ROWS, Number(e.target.value) || 1)))} className={cn(hubSelectClass, "w-28 py-1 text-xs")} />
            <FieldLabel>seed</FieldLabel>
            <input type="number" value={seed} onChange={(e) => setSeed(Math.trunc(Number(e.target.value) || 0))} className={cn(hubSelectClass, "w-24 py-1 text-xs")} />
            <span className="text-[11.5px] text-muted-foreground">the same seed gives the same table</span>
          </>
        ) : (
          <>
            <FieldLabel>blank rows to start with</FieldLabel>
            <input type="number" min={0} value={blankRows} onChange={(e) => setBlankRows(Math.max(0, Math.min(1000, Math.trunc(Number(e.target.value) || 0))))} className={cn(hubSelectClass, "w-24 py-1 text-xs")} />
          </>
        )}
      </div>
      {"error" in built ? (
        <Callout tone="danger">{built.error}</Callout>
      ) : (
        <div className="max-h-44 overflow-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr>
                {built.df.columns.map((c) => (
                  <th key={c.name} className="sticky top-0 border-b border-border bg-muted px-2 py-1 text-left font-medium">
                    {c.name} <span className="font-normal text-muted-foreground">{c.type === "string" ? "text" : c.type === "int64" ? "whole" : c.type === "float64" ? "number" : c.type === "datetime" ? "date" : c.type}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: Math.min(built.df.rowCount, 8) }, (_, r) => (
                <tr key={r}>
                  {built.df.columns.map((c) => (
                    <td key={c.name} className="border-b border-border/50 px-2 py-0.5 tabular-nums">
                      {c.values[r] === null ? "" : String(c.values[r])}
                    </td>
                  ))}
                </tr>
              ))}
              {built.df.rowCount === 0 && (
                <tr>
                  <td colSpan={Math.max(1, built.df.columns.length)} className="px-2 py-2 text-muted-foreground">
                    No rows yet. The table starts empty with these columns.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {failure && <Callout tone="danger">{failure}</Callout>}
      <HubButton variant="gradient" className="self-end" busy={busy} disabled={busy || "error" in built} onClick={() => void add()}>
        Add as table
      </HubButton>
    </Panel>
  );
}
