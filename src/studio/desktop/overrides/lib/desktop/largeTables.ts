// Text tables too large for the Data Hub's own import go to it as Parquet (docs/native-port/03 step 2). The Data Hub
// keeps a large CSV as the file plus an index of every row's offset, built and held in the page, and saves that index
// as one JSON text; past roughly 45 million rows the text is longer than JavaScript allows and the import fails
// ("Invalid string length", measured on a 2 GB file with 56 million rows). For such a file read from the disk, native
// DuckDB converts it first (`engine_convert_parquet`, seconds), and the Data Hub imports the Parquet file instead.
//
// Only then: the Data Hub imports a large Parquet file as its first 100,000 rows (with the whole file kept), so a CSV
// it can still index is better imported as it is.
import { invoke } from '@tauri-apps/api/core';
import { TauriFileHandle, diskOriginSettled } from '../../../platform/fs/handles';
import { fsx } from '../../../platform/fs/native';

/** Below this a file is never converted (its rows cannot reach the limit below). */
export const NATIVE_TABLE_FROM = 512 * 1024 * 1024;
/** Rows past which the Data Hub's row index no longer fits in a JavaScript string (about 45 million), with room. */
export const ROW_INDEX_LIMIT = 40_000_000;
const SAMPLE_BYTES = 1024 * 1024;

const KINDS: Record<string, string> = { csv: 'csv', tsv: 'tsv', psv: 'psv', jsonl: 'jsonl', ndjson: 'jsonl' };

interface Converted {
    path: string;
    rows: number;
    bytes: number;
    milliseconds: number;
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
    if (size < NATIVE_TABLE_FROM || !KINDS[name.slice(name.lastIndexOf('.') + 1).toLowerCase()]) return null;
    const sample = new TextDecoder().decode(await fsx.read(path, 0, SAMPLE_BYTES));
    const kind = nativeKind(name, size, sample);
    return kind ? invoke<Converted>('engine_convert_parquet', { source: path, kind }) : null;
}

/** The file the Data Hub should import: `file` itself, or its Parquet copy when it is a text table read from the disk
 *  with more rows than the Data Hub can index. */
export async function asNativeTable(file: File, report?: (progress: { stage?: string }) => void): Promise<File> {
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
