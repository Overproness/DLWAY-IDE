"use client";
// The rows a count opens: their key, what the model said and (when the dataset is the one evaluated) their values. From here they can be read as a full grid, saved as a dataset,
// and one of them can be explained ("Why?").

import { useContext, useMemo, useState } from "react";
import { toast } from "sonner";
import { DataGrid } from "@/components/studio/grid/DataGrid";
import { dataFrameSource } from "@/components/studio/grid/adapters/dataFrameSource";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { rowsForKeys } from "@/lib/ml/errors/features";
import type { EvaluationErrors } from "@/lib/ml/errors/job";
import { buildErrorRowsFrame, saveErrorRowsAsDataset } from "@/lib/ml/errors/saveRows";
import type { ErrorsDataset } from "@/lib/ml/errors/sources";
import { HubButton } from "../../datahub/ui/hub";
import { ErrorsContext } from "./context";
import { WhyDialog, type WhyRequest } from "./WhyDialog";
import { MediaThumb, mediaRefOf } from "./MediaThumb";

export const pct = (v: number | null | undefined, digits = 1): string => (v === null || v === undefined || !Number.isFinite(v) ? "–" : `${(v * 100).toFixed(digits)}%`);
export const num = (v: number | null | undefined, digits = 3): string => (v === null || v === undefined || !Number.isFinite(v) ? "–" : v.toFixed(digits));

export interface OpenedRows {
  title: string;
  at: number[];
}

/** A second model's answer for the same rows, shown beside the first's. */
export interface OtherAnswers {
  label: string;
  answer: (at: number) => string;
}

export function RowsTable({ opened, result, dataset, onClose, other }: { opened: OpenedRows; result: EvaluationErrors; dataset: ErrorsDataset | null; onClose: () => void; other?: OtherAnswers }) {
  const { explainModelId } = useContext(ErrorsContext);
  const p = result.predictions;
  const shownAt = opened.at.slice(0, 100);
  const hasValues = result.rowsMatch && !!dataset;
  const records = useMemo(() => (result.rowsMatch && dataset ? rowsForKeys(dataset.records, opened.at.slice(0, 100).map((at) => p.keys[at]), p.keyKind) : null), [dataset, p, result.rowsMatch, opened]);
  // The input columns when there are any; else (a dataset of free text, say) the first columns that are not the target.
  const target = result.asset.metadata?.targetColumn;
  const columns = result.features.length > 0 ? result.features.slice(0, 6).map((f) => f.name) : hasValues ? dataset.headers.filter((h) => h !== target && h !== "split").slice(0, 3) : [];
  const label = (value: number): string => (p.task === "classification" ? (p.classes[value] ?? String(value)) : num(value, 4));
  const [grid, setGrid] = useState(false);
  const [why, setWhy] = useState<WhyRequest | null>(null);
  const rowName = (at: number) => (p.keyKind === "position" ? Number(p.keys[at]) + 1 : String(p.keys[at]));
  // A table of pictures: each row's picture beside its answer.
  const pictures = hasValues && dataset.headers.includes("media_ref");

  return (
    <div className="space-y-1.5 rounded-md border border-border p-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium">
          {opened.title} <span className="font-normal text-muted-foreground">· {opened.at.length.toLocaleString()} row{opened.at.length === 1 ? "" : "s"}{opened.at.length > shownAt.length ? `, first ${shownAt.length}` : ""}</span>
        </p>
        <span className="flex gap-1.5">
          {hasValues && (
            <HubButton size="sm" onClick={() => setGrid(true)} title="Every row and every column, in a grid">
              Open in a grid
            </HubButton>
          )}
          <HubButton size="sm" onClick={onClose}>
            Close
          </HubButton>
        </span>
      </div>
      <div className="max-h-64 overflow-auto">
        <table className="w-full min-w-[520px] text-xs">
          <thead className="sticky top-0 bg-background text-left text-[10.5px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="py-1 pr-3">Row</th>
              {pictures && <th className="pr-3">Picture</th>}
              <th className="pr-3">Actual</th>
              <th className="pr-3">Predicted</th>
              {other && <th className="pr-3">{other.label}</th>}
              {p.task === "classification" && <th className="pr-3 text-right">Confidence</th>}
              {explainModelId && hasValues && <th className="pr-3" />}
              {columns.map((c) => (
                <th key={c} className="pr-3">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shownAt.map((at, i) => {
              const row = records?.[i] ?? null;
              const confidence = p.scores?.[at]?.[p.predicted[at]];
              return (
                <tr key={at} className="border-t border-border/50">
                  <td className="py-0.5 pr-3 font-mono">{rowName(at)}</td>
                  {pictures && <td className="py-0.5 pr-3">{mediaRefOf(row) ? <MediaThumb mediaRef={mediaRefOf(row)!} name={typeof row?.file_name === "string" ? row.file_name : undefined} size={36} /> : "–"}</td>}
                  <td className="pr-3">{label(p.actual[at])}</td>
                  <td className={`pr-3 ${p.actual[at] !== p.predicted[at] && p.task === "classification" ? "text-hub-danger" : ""}`}>{label(p.predicted[at])}</td>
                  {other && <td className="pr-3">{other.answer(at)}</td>}
                  {p.task === "classification" && <td className="pr-3 text-right font-mono tabular-nums">{confidence === undefined ? "–" : pct(confidence, 0)}</td>}
                  {explainModelId && hasValues && (
                    <td className="pr-3">
                      {row && (
                        <button
                          type="button"
                          className="text-[11px] text-primary underline-offset-2 hover:underline"
                          aria-label={`Why did the model answer this for row ${rowName(at)}?`}
                          onClick={() => setWhy({ kind: "row", title: `Row ${rowName(at)}`, record: row, positiveClass: p.task === "classification" ? p.classes[p.predicted[at]] : undefined, actualClass: p.task === "classification" ? p.classes[p.actual[at]] : undefined })}
                        >
                          Why?
                        </button>
                      )}
                    </td>
                  )}
                  {columns.map((c) => (
                    <td key={c} className="max-w-[10rem] truncate pr-3 font-mono" title={row ? String(row[c] ?? "") : undefined}>
                      {row ? String(row[c] ?? "") : "–"}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {result.featureNote && <p className="text-[11px] text-muted-foreground">{result.featureNote}</p>}
      {hasValues && <SaveRows opened={opened} result={result} dataset={dataset} />}
      {grid && hasValues && <RowsGrid opened={opened} result={result} dataset={dataset} onClose={() => setGrid(false)} />}
      {why && explainModelId && dataset && <WhyDialog modelAssetId={explainModelId} dataset={dataset} request={why} onClose={() => setWhy(null)} />}
    </div>
  );
}

/** All of the rows a count opened, with every column of the dataset and what the model said, in the Data Hub's grid. */
function RowsGrid({ opened, result, dataset, onClose }: { opened: OpenedRows; result: EvaluationErrors; dataset: ErrorsDataset; onClose: () => void }) {
  const frame = useMemo(() => buildErrorRowsFrame(result.predictions, opened.at, dataset), [result.predictions, opened, dataset]);
  const source = useMemo(() => dataFrameSource(`errors-${result.asset.id}-${opened.title}`, frame.df), [frame, result.asset.id, opened.title]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[80vh] max-w-[min(1100px,95vw)] flex-col gap-3 sm:max-w-[min(1100px,95vw)]">
        <DialogHeader>
          <DialogTitle className="text-[13.5px]">{opened.title}</DialogTitle>
          <DialogDescription className="text-[11.5px]">
            {frame.df.rowCount.toLocaleString()} rows with the dataset&apos;s columns and, at the end, what the model said ({frame.added.join(", ")}).
            {frame.missing > 0 ? ` ${frame.missing} rows could not be found in the dataset and are left out.` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-border">
          <DataGrid source={source} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** "Save these rows as a dataset": the rows a count opened, with the model's answer beside each, as a new dataset in the Data Hub. */
function SaveRows({ opened, result, dataset }: { opened: OpenedRows; result: EvaluationErrors; dataset: ErrorsDataset }) {
  const { projectId } = useContext(ErrorsContext);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const suggested = `${result.asset.name} errors: ${opened.title}`.slice(0, 80);
  const target = typeof result.asset.metadata?.targetColumn === "string" ? result.asset.metadata.targetColumn : undefined;

  const save = async () => {
    const chosen = (name.trim() || suggested).trim();
    setBusy(true);
    setMessage(null);
    try {
      const saved = await saveErrorRowsAsDataset({ projectId, predictions: result.predictions, at: opened.at, dataset, name: chosen, title: opened.title, targetColumn: target });
      const text = `Saved “${saved.datasetName}”: ${saved.rowCount.toLocaleString()} rows, ${saved.columnCount} columns, with predicted, confidence and correct beside each row.${saved.missing > 0 ? ` ${saved.missing} rows could not be found in the open dataset and are left out.` : ""} It is in the Data Hub.`;
      setMessage({ kind: "ok", text });
      setNaming(false);
      toast.success(`Saved “${saved.datasetName}” to the Data Hub`);
    } catch (error) {
      setMessage({ kind: "error", text: error instanceof Error ? error.message : "The rows could not be saved." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1.5 border-t border-border/60 pt-2">
      {!naming ? (
        <HubButton
          size="sm"
          onClick={() => {
            setName(suggested);
            setNaming(true);
            setMessage(null);
          }}
        >
          Save these rows as a dataset
        </HubButton>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="Name of the new dataset" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !busy && void save()} className="h-7 min-w-[16rem] flex-1 rounded-md border border-input bg-background px-2 text-xs" />
          <HubButton size="sm" variant="solid" busy={busy} disabled={busy || !projectId} onClick={() => void save()}>
            Save
          </HubButton>
          <HubButton size="sm" disabled={busy} onClick={() => setNaming(false)}>
            Cancel
          </HubButton>
        </div>
      )}
      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={`text-[11.5px] ${message.kind === "error" ? "text-hub-danger" : "text-hub-success"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
