// Text tables too large for the Data Hub's own import go to it as Parquet (docs/native-port/03 step 2). The Data Hub
// keeps a large CSV as the file plus an index of every row's offset, built and held in the page, and saves that index
// as one JSON text; past roughly 45 million rows the text is longer than JavaScript allows and the import fails
// ("Invalid string length", measured on a 2 GB file with 56 million rows). For such a file read from the disk, native
// DuckDB converts it first (`engine_convert_parquet`, seconds), and the Data Hub imports the Parquet file instead.
//
// Only then: the Data Hub imports a large Parquet file as its first 100,000 rows (with the whole file kept), so a CSV
// it can still index is better imported as it is.
//
// Workbooks, SQLite databases, Arrow files and NumPy arrays (docs/mvs/decisions.md D-25): the page parses these whole in
// memory, and its readers stop at 16 MB and 200,000 rows (SQLite and Arrow files are imported as 100,000). Such a file from
// the disk past either limit is read natively into Parquet (`formats_convert`, the same table cell for cell), and so is
// an OpenDocument sheet, which the page does not read at all. The first sheet or table, as the page takes. Where the
// native reader cannot (a workbook locked with a password, an .xlsb with compact cells, an "xls" that is really a web
// page, an Arrow column of a nested type), the page reads it as before.
import { invoke } from '@tauri-apps/api/core';
import { TauriFileHandle, diskOriginSettled } from '../../../platform/fs/handles';
import { fsx } from '../../../platform/fs/native';

/** Below this a file is never converted (its rows cannot reach the limit below). */
export const NATIVE_TABLE_FROM = 512 * 1024 * 1024;
/** Rows past which the Data Hub's row index no longer fits in a JavaScript string (about 45 million), with room. */
export const ROW_INDEX_LIMIT = 40_000_000;
const SAMPLE_BYTES = 1024 * 1024;

const KINDS: Record<string, string> = { csv: 'csv', tsv: 'tsv', psv: 'psv', jsonl: 'jsonl', ndjson: 'jsonl' };

/** The error of a native job that was stopped (src-tauri/src/domain/jobs). */
const STOPPED = 'Stopped.';

/** Workbook extensions read natively. */
export const WORKBOOKS = new Set(['xlsx', 'xlsm', 'xlsb', 'xls', 'ods']);
/** All extensions read natively: workbooks, SQLite databases, Arrow files and NumPy arrays (the page's extensions). */
export const NATIVE_FORMATS = new Set([...WORKBOOKS, 'db', 'sqlite', 'sqlite3', 'arrow', 'feather', 'npy']);
/** The page's limits for a table it parses (`PARSED_TABLE_MAX_BYTES`, `PARSED_TABLE_MAX_ROWS` in readableTable.ts). */
export const PAGE_TABLE_BYTES = 16 * 1024 * 1024;
export const PAGE_TABLE_ROWS = 200_000;
/**
 * SQLite and Arrow files are imported by the page as their first 100,000 rows (`DEFAULT_ROW_LIMIT` in lib/dataHub/parse/sqlite.ts and arrow.ts), though its
 * readers take 200,000: between the two the import kept 100,000 rows while a native pipeline run read the whole table, so the two disagreed (docs/mvs/decisions.md D-25).
 * Such a file with more rows than the import keeps goes to the native reader. (A NumPy array has no row limit at import, so it keeps the readers' 200,000.)
 */
export const PAGE_IMPORT_ROWS = 100_000;
const IMPORT_LIMITED = new Set(['db', 'sqlite', 'sqlite3', 'arrow', 'feather']);

/** A sheet of a workbook or a table of a SQLite database (`formats_tables`). */
interface TableInfo {
    name: string;
    visible: boolean;
    worksheet: boolean;
    /** A workbook's declared rows (header row included); the data rows of the other formats. */
    rows: number | null;
    columns: number | null;
}

interface FormatConverted extends Converted {
    headers: string[];
    columns: { name: string; type: string }[];
    /** `xlsx`, `xlsb`, `xls`, `ods`, `sqlite`, `arrow` or `npy`. */
    kind: string;
    /** The sheet or SQLite table read (empty for Arrow and NumPy), and all of them. */
    table: string;
    tables: string[];
    timeZone: string;
}

const extension = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

/** Whether a file goes to the native reader: an OpenDocument sheet always; another past the page's limits, by its size
 *  or by the rows of its first sheet or table (a workbook's declared rows include the header). */
export function nativeFormat(name: string, size: number, firstTableRows: number | null): boolean {
    const ext = extension(name);
    if (!NATIVE_FORMATS.has(ext)) return false;
    if (ext === 'ods' || size > PAGE_TABLE_BYTES) return true;
    return (firstTableRows ?? 0) > (IMPORT_LIMITED.has(ext) ? PAGE_IMPORT_ROWS : PAGE_TABLE_ROWS + (WORKBOOKS.has(ext) ? 1 : 0));
}

/** A workbook, SQLite database, Arrow file or NumPy array on disk as Parquet, or null when it stays with the page. */
async function formatOnDisk(path: string, name: string, size: number, report?: (progress: { stage?: string }) => void): Promise<FormatConverted | null> {
    if (!NATIVE_FORMATS.has(extension(name))) return null;
    let rows: number | null = null;
    if (!nativeFormat(name, size, null)) {
        try {
            rows = (await invoke<TableInfo[]>('formats_tables', { source: path }))[0]?.rows ?? null;
        } catch {
            return null;
        }
        if (!nativeFormat(name, size, rows)) return null;
    }
    report?.({ stage: WORKBOOKS.has(extension(name)) ? 'Reading the workbook…' : 'Reading the file…' });
    try {
        return await invoke<FormatConverted>('formats_convert', { source: path, request: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Stopped from the Jobs panel: the import stops too, rather than the page reading the file.
        if (message === STOPPED) throw new Error(`Reading ${name} was stopped.`);
        console.warn(`[DLWAY] ${name} is read by the page: ${message}`);
        return null;
    }
}

interface Converted {
    path: string;
    rows: number;
    bytes: number;
    milliseconds: number;
}

/** The rows of a Parquet file, from its footer; null when it cannot be read. The page imports only the first 100,000
 *  rows of a larger one (its preview and saved table); on the desktop the readers then read the whole file, which the
 *  engine reads from the project's store by path (build patches in scripts/vite-studio.mjs). */
export async function parquetRows(file: Blob): Promise<number | null> {
    try {
        const { parquetMetadataAsync } = await import('hyparquet');
        const metadata = await parquetMetadataAsync({ byteLength: file.size, slice: (start: number, end?: number) => file.slice(start, end).arrayBuffer() });
        return Number(metadata.num_rows);
    } catch {
        return null;
    }
}

/** About how many lines a file of `size` bytes has, from its first bytes. */
export function estimateRows(sample: string, size: number): number {
    const lines = sample.split('\n').length - 1;
    if (lines <= 1) return 0;
    const bytes = new TextEncoder().encode(sample.slice(0, sample.lastIndexOf('\n') + 1)).length;
    return Math.round((size / bytes) * lines);
}

/** The kind to convert a file as, or null to import it as it is. */
export function nativeKind(name: string, size: number, sample: string): string | null {
    if (size < NATIVE_TABLE_FROM) return null;
    const kind = KINDS[name.slice(name.lastIndexOf('.') + 1).toLowerCase()];
    return kind && estimateRows(sample, size) > ROW_INDEX_LIMIT ? kind : null;
}

/** Converts a file on disk when the Data Hub could not import it as it is; null otherwise. */
export async function convertOnDisk(path: string, name: string, size: number): Promise<Converted | null> {
    if (NATIVE_FORMATS.has(extension(name))) return formatOnDisk(path, name, size);
    if (size < NATIVE_TABLE_FROM || !KINDS[name.slice(name.lastIndexOf('.') + 1).toLowerCase()]) return null;
    const sample = new TextDecoder().decode(await fsx.read(path, 0, SAMPLE_BYTES));
    const kind = nativeKind(name, size, sample);
    return kind ? invoke<Converted>('engine_convert_parquet', { source: path, kind }) : null;
}

/** The file the Data Hub should import: `file` itself, or its Parquet copy when it is a text table read from the disk
 *  with more rows than the Data Hub can index. */
export async function asNativeTable(file: File, report?: (progress: { stage?: string }) => void): Promise<File> {
    if (NATIVE_FORMATS.has(extension(file.name))) {
        const origin = await diskOriginSettled(file);
        if (!origin) return file;
        const converted = await formatOnDisk(origin.path, file.name, file.size, report);
        return converted ? new TauriFileHandle(converted.path).getFile() : file;
    }
    if (file.size < NATIVE_TABLE_FROM) return file;
    // A dropped or chosen file's path may still be on its way (pickedPaths.ts).
    const origin = await diskOriginSettled(file);
    if (!origin) return file;
    const kind = nativeKind(file.name, file.size, await file.slice(0, SAMPLE_BYTES).text());
    if (!kind) return file;
    report?.({ stage: 'Converting to Parquet…' });
    const converted = await invoke<Converted>('engine_convert_parquet', { source: origin.path, kind });
    return new TauriFileHandle(converted.path).getFile();
}
