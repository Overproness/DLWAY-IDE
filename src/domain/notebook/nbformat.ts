// Jupyter notebooks (.ipynb, nbformat 4) for the IDE's notebook editor (docs/native-port/15 item 5,
// docs/mvs/04-ide-core.md C-2). Pure: reading and writing the file, and turning kernel messages into cell outputs.

export type CellType = 'code' | 'markdown' | 'raw';

export interface NotebookOutput {
    output_type: 'stream' | 'display_data' | 'execute_result' | 'error';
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

const joined = (value: unknown): string => (Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : '');

let counter = 0;
export const newCellId = () => `cell-${Date.now().toString(36)}-${(counter++).toString(36)}`;

/** Reads a notebook; an empty file is a new notebook with one code cell. */
export function parseNotebook(text: string): Notebook {
    if (!text.trim()) return { cells: [emptyCell('code')], metadata: defaultMetadata(), nbformat: 4, nbformat_minor: 5 };
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!Array.isArray(raw.cells)) throw new Error('This is not a Jupyter notebook (no cells).');
    const cells = (raw.cells as Record<string, unknown>[]).map((cell) => {
        const { cell_type, source, metadata, outputs, execution_count, id, ...extra } = cell;
        return {
            id: typeof id === 'string' && id ? id : newCellId(),
            cell_type: (cell_type === 'markdown' || cell_type === 'raw' ? cell_type : 'code') as CellType,
            source: joined(source),
            metadata: (metadata as Record<string, unknown>) ?? {},
            outputs: Array.isArray(outputs) ? (outputs as NotebookOutput[]) : [],
            execution_count: typeof execution_count === 'number' ? execution_count : null,
            extra,
        };
    });
    return { cells, metadata: (raw.metadata as Record<string, unknown>) ?? defaultMetadata(), nbformat: Number(raw.nbformat ?? 4), nbformat_minor: Number(raw.nbformat_minor ?? 5) };
}

function defaultMetadata(): Record<string, unknown> {
    return { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } };
}

export function emptyCell(type: CellType): NotebookCell {
    return { id: newCellId(), cell_type: type, source: '', metadata: {}, outputs: [], execution_count: null, extra: {} };
}

/** A source as nbformat stores it: lines, each but the last ending with a newline. */
export function toLines(text: string): string[] {
    if (!text) return [];
    const parts = text.split('\n');
    return parts.map((line, i) => (i < parts.length - 1 ? `${line}\n` : line)).filter((line, i, all) => !(i === all.length - 1 && line === ''));
}

/** Writes the notebook as Jupyter does (one-space indentation is JupyterLab's; one is fine for any reader). */
export function serializeNotebook(notebook: Notebook): string {
    const cells = notebook.cells.map((cell) => {
        const base: Record<string, unknown> = { ...cell.extra, cell_type: cell.cell_type, id: cell.id, metadata: cell.metadata, source: toLines(cell.source) };
        if (cell.cell_type === 'code') {
            base.execution_count = cell.execution_count;
            base.outputs = cell.outputs.map((o) => (o.output_type === 'stream' ? { ...o, text: toLines(joined(o.text)) } : o));
        }
        return base;
    });
    return `${JSON.stringify({ cells, metadata: notebook.metadata, nbformat: notebook.nbformat || 4, nbformat_minor: Math.max(notebook.nbformat_minor || 5, 5) }, null, 1)}\n`;
}

/** A Jupyter message from the kernel as a cell output, or null when it is not one. Consecutive stream text of the
 * same stream is merged, as Jupyter front ends do. */
export function applyMessage(outputs: NotebookOutput[], msgType: string, content: Record<string, unknown>): NotebookOutput[] {
    if (msgType === 'stream') {
        const name = String(content.name ?? 'stdout');
        const text = String(content.text ?? '');
        const last = outputs[outputs.length - 1];
        if (last && last.output_type === 'stream' && last.name === name) return [...outputs.slice(0, -1), { ...last, text: joined(last.text) + text }];
        return [...outputs, { output_type: 'stream', name, text }];
    }
    if (msgType === 'display_data') return [...outputs, { output_type: 'display_data', data: (content.data as Record<string, unknown>) ?? {}, metadata: (content.metadata as Record<string, unknown>) ?? {} }];
    if (msgType === 'execute_result') return [...outputs, { output_type: 'execute_result', data: (content.data as Record<string, unknown>) ?? {}, metadata: {}, execution_count: (content.execution_count as number) ?? null }];
    if (msgType === 'error') return [...outputs, { output_type: 'error', ename: String(content.ename ?? 'Error'), evalue: String(content.evalue ?? ''), traceback: (content.traceback as string[]) ?? [] }];
    return outputs;
}

/** Terminal colour codes in tracebacks, removed for plain display. */
export const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '');
