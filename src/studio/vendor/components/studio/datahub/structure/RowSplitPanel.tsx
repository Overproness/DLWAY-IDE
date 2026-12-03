"use client";
// Splits for a table: deal the rows into train, validation and test, and see the result before saving. The same screen offers file splits for image and
// folder datasets (StructureManager's own tab); this one is for rows. Four ways: random, stratified (the same mix of a column in every part), grouped (rows
// of one customer stay together) and by time (oldest train, newest test). Saving adds a "split" column as a new version of the dataset, which Model Builder and
// Pipelines read.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { getActiveProjectId } from "@/lib/project-store";
import { defaultsFromSchema, openRowSplitSource, previewRowSplit, saveRowSplit, type RowSplitPreview, type RowSplitSource } from "@/lib/dataHub/transform/applyRowSplit";
import { partSizes, type RowSplitConfig, type SplitMode, type SplitPart } from "@/lib/dataHub/transform/rowSplit";
import { HubButton, LoadingMessage, SectionLabel, Toggle } from "../ui/hub";

const MODES: { mode: SplitMode; title: string; text: string; needs?: string }[] = [
  { mode: "random", title: "Random", text: "Shuffle the rows and deal them out." },
  { mode: "stratified", title: "Stratified", text: "Keep the same mix in every part. With 26.5% churners overall, train, validation and test each get about 26.5% churners. Use it when one class is rare.", needs: "Balance on" },
  { mode: "grouped", title: "Grouped", text: "Keep related rows together. All rows of one customer land in the same part, so the model is not tested on someone it trained on.", needs: "Group by" },
  { mode: "time", title: "By time", text: "Oldest rows train, newest rows test. Use it when you predict the future.", needs: "Date column" },
];

const PART_LABEL: Record<SplitPart, string> = { train: "Train", val: "Validation", test: "Test" };
const STRATUM_COLOURS = ["var(--viz-1)", "var(--viz-2)", "var(--viz-3)", "#8b5cf6", "#e5b800", "#d6457a", "#64748b"];

const inputClass = "h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs tabular-nums";
const selectClass = "h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs";

/** The "Group by" choice that groups copies of a row rather than reading a column. */
const COPIES = "\u0000copies";

const toNumber = (text: string): number => (text.trim() === "" ? Number.NaN : Number(text));

export function RowSplitPanel({ datasetId, onSaved, initial }: { datasetId: string; onSaved?: () => void; initial?: { mode: SplitMode; column?: string; identicalOn?: string[] } }) {
  const dataset = useDatasetStore((s) => s.datasets[datasetId]);
  const projectId = getActiveProjectId();

  const [source, setSource] = useState<RowSplitSource | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let opened: RowSplitSource | null = null;
    if (!projectId) return;
    openRowSplitSource(projectId, datasetId).then(
      (s) => {
        if (!live) {
          void s?.close();
          return;
        }
        opened = s;
        setSource(s);
        if (!s) setSourceError("This dataset's format cannot be read as a table, so its rows cannot be split here.");
      },
      (err) => live && setSourceError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
      void opened?.close();
    };
  }, [datasetId, projectId]);

  const columns = useMemo(() => source?.columns.map((c) => c.name) ?? [], [source]);
  const defaults = useMemo(() => defaultsFromSchema(dataset?.mlSchema, columns), [dataset?.mlSchema, columns]);
  const hasSplit = columns.includes("split");
  const dateColumns = useMemo(() => source?.columns.filter((c) => /^(Date|Timestamp)/.test(c.type)).map((c) => c.name) ?? [], [source]);

  const [mode, setMode] = useState<SplitMode>(initial?.mode ?? "random");
  const [train, setTrain] = useState("70");
  const [val, setVal] = useState("15");
  const [test, setTest] = useState("15");
  const [seedText, setSeedText] = useState("42");
  const [chosenColumn, setChosenColumn] = useState<Record<SplitMode, string>>({ random: "", stratified: "", grouped: "", time: "", ...(initial?.column ? { [initial.mode]: initial.column } : initial?.identicalOn?.length ? { grouped: COPIES } : null) });
  const [lockTest, setLockTest] = useState(false);
  const [balanceChoice, setBalanceChoice] = useState<string | null>(null);

  // The columns that make two rows copies: what the screen was opened with, else every column but the row's id and an earlier split.
  const copyColumns = useMemo(() => (initial?.identicalOn?.length ? initial.identicalOn : columns.filter((c) => c !== "split" && c !== defaults.key)), [initial, columns, defaults.key]);
  // A default from the saved roles is used only if the list offers it: an earlier "split" column is never grouped or balanced by without being chosen.
  const offered = (name: string | undefined) => (name && name !== "split" ? name : undefined);
  const column = chosenColumn[mode] || offered(mode === "stratified" ? defaults.target : mode === "grouped" ? defaults.group : mode === "time" ? (defaults.time ?? dateColumns[0]) : undefined) || "";
  const copies = mode === "grouped" && column === COPIES;
  const balanceColumn = balanceChoice === null ? (mode === "stratified" ? column : defaults.target) || undefined : balanceChoice || undefined;

  const shares = { train: toNumber(train), val: toNumber(val), test: toNumber(test) };
  const total = shares.train + shares.val + shares.test;
  const sharesProblem = [shares.train, shares.val, shares.test].some((n) => Number.isNaN(n) || n < 0)
    ? "Enter the shares as numbers."
    : shares.train <= 0
      ? "Train needs some rows."
      : Math.abs(total - 100) > 0.001
        ? `The three shares add up to ${Number(total.toFixed(2))}, not 100.`
        : null;
  const needsColumn = MODES.find((m) => m.mode === mode)?.needs;
  const columnProblem = needsColumn && !column ? `Choose the ${needsColumn.toLowerCase()}.` : null;
  const problem = sharesProblem ?? columnProblem;

  const config: RowSplitConfig = useMemo(
    () => ({ mode, train: shares.train / 100, val: shares.val / 100, test: shares.test / 100, seed: Math.floor(Number(seedText) || 0), column: copies ? undefined : column || undefined, identicalOn: copies ? copyColumns : undefined, keyColumn: defaults.key, lockTest: lockTest && hasSplit }),
    [column, copies, copyColumns, defaults.key, hasSplit, lockTest, mode, seedText, shares.test, shares.train, shares.val],
  );

  const [preview, setPreview] = useState<RowSplitPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const run = useRef(0);
  useEffect(() => {
    if (!source || problem) {
      queueMicrotask(() => setPreview(null));
      return;
    }
    const id = ++run.current;
    const timer = setTimeout(() => {
      setWorking(true);
      previewRowSplit(source, config, balanceColumn).then(
        (p) => {
          if (run.current !== id) return;
          setPreview(p);
          setPreviewError(null);
          setWorking(false);
        },
        (err) => {
          if (run.current !== id) return;
          setPreview(null);
          setPreviewError(err instanceof Error ? err.message : String(err));
          setWorking(false);
        },
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [balanceColumn, config, problem, source]);

  const [saving, setSaving] = useState(false);
  const save = useCallback(async () => {
    if (!source || !projectId || problem) return;
    setSaving(true);
    try {
      const result = await saveRowSplit(projectId, datasetId, source, config);
      if (!result.ok) {
        toast.error(result.reason === "too-many-rows-for-js-fallback" ? `The table has ${result.rowCount.toLocaleString()} rows; splitting here is limited to ${result.maxRows.toLocaleString()}.` : result.message);
        return;
      }
      toast.success(`Saved the split as version ${result.version.versionNumber}.`, { description: "The dataset now has a split column with train, val and test. Model Builder and Pipelines read it." });
      onSaved?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [config, datasetId, onSaved, problem, projectId, source]);

  if (sourceError) return <p className="p-6 text-xs text-hub-warn">{sourceError}</p>;
  if (!source) return <LoadingMessage>Reading the table…</LoadingMessage>;

  const sizes = partSizes(source.rowCount, { train: shares.train, val: shares.val, test: shares.test });
  const pickColumns = mode === "time" && dateColumns.length > 0 ? dateColumns : columns.filter((c) => c !== "split");
  const colourOf = (stratum: string, all: string[]) => STRATUM_COLOURS[all.indexOf(stratum) % STRATUM_COLOURS.length];

  return (
    <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
      <div className="flex w-[340px] shrink-0 flex-col gap-2 overflow-y-auto border-r border-border/70 p-3.5">
        <SectionLabel>How to split the rows</SectionLabel>
        {MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            onClick={() => setMode(m.mode)}
            className={cn("flex flex-col gap-[3px] rounded-[9px] border px-3 py-2.5 text-left transition-colors", mode === m.mode ? "border-primary/50 bg-primary/[0.08]" : "border-border bg-card/55 hover:border-primary/30")}
          >
            <span className="flex items-center gap-[7px] text-[13px] font-semibold">
              {m.title}
              {mode === m.mode && <span className="text-[11px] font-normal text-hub-success">✓ chosen</span>}
            </span>
            <span className="text-[11.5px] leading-snug text-muted-foreground">{m.text}</span>
          </button>
        ))}

        {needsColumn && (
          <label className="mt-1 flex flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground">
            {needsColumn}
            <select className={selectClass} value={column} onChange={(e) => setChosenColumn((c) => ({ ...c, [mode]: e.target.value }))} aria-label={needsColumn}>
              <option value="">Choose a column…</option>
              {mode === "grouped" && <option value={COPIES}>Copies of a row (no column needed)</option>}
              {pickColumns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            {mode === "stratified" && <span className="normal-case tracking-normal">A number column is balanced by quartile.</span>}
            {mode === "time" && dateColumns.length === 0 && <span className="normal-case tracking-normal">No column is typed as a date; a column of dates written as text works too.</span>}
          </label>
        )}

        <SectionLabel className="mt-2">Share of the rows</SectionLabel>
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              ["Train %", train, setTrain],
              ["Validation %", val, setVal],
              ["Test %", test, setTest],
            ] as const
          ).map(([label, value, set]) => (
            <label key={label} className="flex flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground">
              {label}
              <input className={inputClass} inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} aria-label={label} />
            </label>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-[10.5px] uppercase tracking-wide text-muted-foreground">
          Seed
          <input className={inputClass} inputMode="numeric" value={seedText} onChange={(e) => setSeedText(e.target.value)} aria-label="Seed" />
          <span className="normal-case tracking-normal">The same seed on the same rows always gives the same split.</span>
        </label>
        {hasSplit && (
          <div className="mt-1 flex items-start gap-2 text-xs">
            <Toggle checked={lockTest} onChange={setLockTest} label="Keep the test rows" title="Rows already in test stay there; train and validation are dealt again from the rest." />
            <span>
              Keep the rows already in test
              <span className="block text-[10.5px] text-muted-foreground">This dataset already has a split column. Saving replaces it.</span>
            </span>
          </div>
        )}
        {problem && <p className="text-[11px] text-hub-warn">{problem}</p>}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h3 className="text-sm font-semibold">{dataset?.name ?? "Dataset"}</h3>
            <p className="text-[11px] text-muted-foreground">
              {source.rowCount.toLocaleString()} rows · {Number.isNaN(sizes.train) ? "" : `${sizes.train.toLocaleString()} train, ${sizes.val.toLocaleString()} validation, ${sizes.test.toLocaleString()} test`}
            </p>
          </div>
          <span className="flex-1" />
          <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
            Show the mix of
            <select className={`${selectClass} !w-44`} value={balanceColumn ?? ""} onChange={(e) => setBalanceChoice(e.target.value)} aria-label="Column whose mix is shown">
              <option value="">(nothing)</option>
              {columns.filter((c) => c !== "split").map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <HubButton variant="gradient" busy={saving} disabled={saving || !!problem || !preview} onClick={() => void save()}>
            Save the split
          </HubButton>
        </div>

        {previewError && <p role="alert" className="text-xs text-hub-danger">{previewError}</p>}
        {!preview && !previewError && !problem && <LoadingMessage>{working ? "Working out the split…" : "…"}</LoadingMessage>}

        {preview && (
          <section aria-label="The split" className="space-y-3">
            {(["train", "val", "test"] as const).map((part) => {
              const summary = preview.summary.parts.find((p) => p.part === part)!;
              const share = source.rowCount === 0 ? 0 : summary.rows / source.rowCount;
              return (
                <div key={part} className="rounded-[9px] border border-border p-3" aria-label={`${PART_LABEL[part]} rows`}>
                  <div className="mb-2 flex items-baseline gap-3">
                    <span className="text-[13px] font-semibold">{PART_LABEL[part]}</span>
                    <span className="font-mono text-xs tabular-nums">{summary.rows.toLocaleString()} rows</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{(share * 100).toFixed(1)}% of the table</span>
                  </div>
                  {preview.balanceColumn && summary.rows > 0 ? (
                    <>
                      <div className="flex h-4 overflow-hidden rounded-sm bg-foreground/[0.05]" role="img" aria-label={`Mix of ${preview.balanceColumn} in ${PART_LABEL[part]}`}>
                        {summary.balance.map((b) => (
                          <span key={b.stratum} title={`${b.stratum}: ${b.rows.toLocaleString()} (${(b.share * 100).toFixed(1)}%)`} style={{ width: `${b.share * 100}%`, background: colourOf(b.stratum, preview.summary.strata) }} />
                        ))}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-muted-foreground">
                        {summary.balance.slice(0, 8).map((b) => (
                          <span key={b.stratum} className="flex items-center gap-1.5">
                            <span aria-hidden className="inline-block h-2 w-2 rounded-sm" style={{ background: colourOf(b.stratum, preview.summary.strata) }} />
                            {b.stratum} <span className="font-mono tabular-nums text-foreground">{(b.share * 100).toFixed(1)}%</span>
                          </span>
                        ))}
                        {summary.balance.length > 8 && <span>and {summary.balance.length - 8} more</span>}
                      </div>
                    </>
                  ) : (
                    <div className="h-4 overflow-hidden rounded-sm bg-foreground/[0.05]">
                      <span className="block h-full bg-primary/50" style={{ width: `${share * 100}%` }} />
                    </div>
                  )}
                </div>
              );
            })}
            <p className="text-[11px] leading-snug text-muted-foreground">
              {preview.result.notes.lockedTest > 0 && `${preview.result.notes.lockedTest.toLocaleString()} rows already in test were kept there. `}
              {preview.result.notes.emptyValues > 0 && (mode === "time" ? `${preview.result.notes.emptyValues.toLocaleString()} rows have no date and are placed first, in train. ` : mode === "grouped" ? `${preview.result.notes.emptyValues.toLocaleString()} rows have no group value; each is a group of its own. ` : `${preview.result.notes.emptyValues.toLocaleString()} rows are empty in the chosen column and form a group of their own. `)}
              {defaults.key ? `Each row's place comes from a hash of the seed and its ${defaults.key}.` : "Each row's place comes from a hash of the seed and its position in the table."} Saving adds a <strong>split</strong> column as a new version of the dataset.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
