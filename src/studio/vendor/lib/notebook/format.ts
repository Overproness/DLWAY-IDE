// Jupyter notebooks (.ipynb, nbformat 4): reading and writing the file, and turning kernel messages into cell outputs.
// Shared by the Web Studio and the desktop IDE (which vendors lib/notebook/), so a notebook behaves the same in both.
// Pure, with relative imports only: the IDE compiles this with its own TypeScript settings.

export type CellType = "code" | "markdown" | "raw";

export interface NotebookOutput {
  output_type: "stream" | "display_data" | "execute_result" | "error";
  name?: string;
  text?: string | string[];
  data?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  execution_count?: number | null;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export interface NotebookCell {
  id: string;
  cell_type: CellType;
  source: string;
  metadata: Record<string, unknown>;
  outputs: NotebookOutput[];
  execution_count: number | null;
  /** Other keys of the cell in the file (attachments…), written back as they were. */
  extra: Record<string, unknown>;
}

export interface Notebook {
  cells: NotebookCell[];
  metadata: Record<string, unknown>;
  nbformat: number;
  nbformat_minor: number;
}

/** A stream output longer than this keeps its end: one runaway loop must not fill the file or the page. */
export const STREAM_LIMIT = 200_000;

export const joined = (value: unknown): string => (Array.isArray(value) ? value.join("") : typeof value === "string" ? value : "");

let counter = 0;
export const newCellId = () => `cell-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export function emptyCell(type: CellType, source = ""): NotebookCell {
  return { id: newCellId(), cell_type: type, source, metadata: {}, outputs: [], execution_count: null, extra: {} };
}

function defaultMetadata(): Record<string, unknown> {
  return { kernelspec: { display_name: "Python 3", language: "python", name: "python3" }, language_info: { name: "python" } };
}

/** Reads a notebook; an empty file is a new notebook with one code cell. */
export function parseNotebook(text: string): Notebook {
  if (!text.trim()) return { cells: [emptyCell("code")], metadata: defaultMetadata(), nbformat: 4, nbformat_minor: 5 };
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!raw || !Array.isArray(raw.cells)) throw new Error("This is not a Jupyter notebook (it has no cells).");
  const seen = new Set<string>();
  const cells = (raw.cells as Record<string, unknown>[]).map((cell) => {
    const { cell_type, source, metadata, outputs, execution_count, id, ...extra } = cell;
    // Two cells with one id (a copy made by hand) would be edited together.
    const cellId = typeof id === "string" && id && !seen.has(id) ? id : newCellId();
    seen.add(cellId);
    return {
      id: cellId,
      cell_type: (cell_type === "markdown" || cell_type === "raw" ? cell_type : "code") as CellType,
      source: joined(source),
      metadata: (metadata as Record<string, unknown>) ?? {},
      outputs: Array.isArray(outputs) ? (outputs as NotebookOutput[]) : [],
      execution_count: typeof execution_count === "number" ? execution_count : null,
      extra,
    };
  });
  if (cells.length === 0) cells.push(emptyCell("code"));
  return { cells, metadata: (raw.metadata as Record<string, unknown>) ?? defaultMetadata(), nbformat: Number(raw.nbformat ?? 4), nbformat_minor: Number(raw.nbformat_minor ?? 5) };
}

/** A source as nbformat stores it: lines, each but the last ending with a newline. */
export function toLines(text: string): string[] {
  if (!text) return [];
  const parts = text.split("\n");
  return parts.map((line, i) => (i < parts.length - 1 ? `${line}\n` : line)).filter((line, i, all) => !(i === all.length - 1 && line === ""));
}

// Cells are never changed in place, so each cell's JSON is worked out once. Typing in one cell of a notebook full of
// figures then costs that cell, not every figure again.
const cellText = new WeakMap<NotebookCell, string>();

function serializeCell(cell: NotebookCell): string {
  let text = cellText.get(cell);
  if (text === undefined) {
    const base: Record<string, unknown> = { ...cell.extra, cell_type: cell.cell_type, id: cell.id, metadata: cell.metadata, source: toLines(cell.source) };
    if (cell.cell_type === "code") {
      base.execution_count = cell.execution_count;
      base.outputs = cell.outputs.map((o) => (o.output_type === "stream" ? { ...o, text: toLines(joined(o.text)) } : o));
    }
    text = `  ${JSON.stringify(base, null, 1).replace(/\n/g, "\n  ")}`;
    cellText.set(cell, text);
  }
  return text;
}

/** Writes the notebook the way Jupyter does (one-space indentation). */
export function serializeNotebook(notebook: Notebook): string {
  const rest = JSON.stringify({ metadata: notebook.metadata, nbformat: notebook.nbformat || 4, nbformat_minor: Math.max(notebook.nbformat_minor || 5, 5) }, null, 1);
  const cells = notebook.cells.length ? `[\n${notebook.cells.map(serializeCell).join(",\n")}\n ]` : "[]";
  return `{\n "cells": ${cells},${rest.slice(1)}\n`;
}

/** A Jupyter message from the kernel added to a cell's outputs; the same array when it is not an output. Consecutive
 *  text of one stream is merged, as Jupyter does. */
export function applyMessage(outputs: NotebookOutput[], msgType: string, content: Record<string, unknown>): NotebookOutput[] {
  if (msgType === "stream") {
    const name = String(content.name ?? "stdout");
    let text = joined(content.text);
    const last = outputs[outputs.length - 1];
    const merge = last && last.output_type === "stream" && last.name === name;
    if (merge) text = joined(last.text) + text;
    // "\r" rewrites the line (progress bars).
    if (text.includes("\r")) text = text.replace(/\r\n/g, "\n").replace(/[^\n]*\r(?=[^\n])/g, "");
    if (text.length > STREAM_LIMIT) text = `… earlier output left out …\n${text.slice(-STREAM_LIMIT)}`;
    const output: NotebookOutput = { output_type: "stream", name, text };
    return merge ? [...outputs.slice(0, -1), output] : [...outputs, output];
  }
  if (msgType === "display_data") return [...outputs, { output_type: "display_data", data: (content.data as Record<string, unknown>) ?? {}, metadata: (content.metadata as Record<string, unknown>) ?? {} }];
  if (msgType === "execute_result") return [...outputs, { output_type: "execute_result", data: (content.data as Record<string, unknown>) ?? {}, metadata: {}, execution_count: (content.execution_count as number) ?? null }];
  if (msgType === "error") return [...outputs, { output_type: "error", ename: String(content.ename ?? "Error"), evalue: String(content.evalue ?? ""), traceback: (content.traceback as string[]) ?? [] }];
  if (msgType === "clear_output") return [];
  return outputs;
}

/** Terminal colour codes in tracebacks, removed for plain display. */
export const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
