// The Data Hub's table readers on the desktop (docs/mvs/decisions.md D-25, "Readers"). The page parses a workbook,
// SQLite database, Arrow file or NumPy array in memory and refuses one past 16 MB or 200,000 rows ("Convert it to
// Parquet"). On the desktop a dataset's file is on the disk (the project's store), so past those limits Rust reads it
// into Parquet (`formats_convert`: the same table, cell for cell) and the engine reads that by path, so profiling,
// PrepFlow and pipelines see the whole table. Below the limits, and wherever the native reader cannot (a workbook
// locked with a password, an .xlsb with compact cells, an Arrow column of a nested type), the web's reader runs as it
// does on the web.
import { invoke } from '@tauri-apps/api/core';
import { getFormat } from '@/lib/dataHub/formats/registry';
import { TauriFileHandle, diskOriginSettled } from '../../../../platform/fs/handles';
import { fsx } from '../../../../platform/fs/native';
import { PARSED_TABLE_MAX_BYTES, readableTable as webReadableTable } from '../../../../../vendor/lib/dataHub/engine/readableTable';

export * from '../../../../../vendor/lib/dataHub/engine/readableTable';

/** The page's format ids the native reader reads (`xlsx` covers .xlsx, .xlsm, .xlsb and .xls). */
const NATIVE_FORMATS = new Set(['xlsx', 'sqlite', 'arrow', 'npy']);

/** Parquet copies made this session, by file (path, size, time) and format. */
const copies = new Map<string, Promise<string>>();

/** The Parquet copy of a store file, made once; null when the file is not on the disk or the native reader cannot. */
async function nativeCopy(file: Blob, formatId: string): Promise<string | null> {
    const origin = await diskOriginSettled(file);
    if (!origin) return null;
    const key = [formatId, origin.path, origin.size, origin.modifiedMs].join('\u0000');
    const made = copies.get(key);
    if (made) {
        const path = await made.catch(() => null);
        // Copies older than a day are tidied away by the next conversion.
        if (path && (await fsx.statOrNull(path))) return path;
        copies.delete(key);
    }
    const making = invoke<{ path: string }>('formats_convert', {
        source: origin.path,
        // As `readableTable` parses: the first sheet or table, a .npy column named `value`, dates in the page's zone.
        request: { format: formatId, fileName: 'value.npy', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    }).then((converted) => converted.path);
    copies.set(key, making);
    try {
        return await making;
    } catch (error) {
        copies.delete(key);
        console.warn(`[DLWAY] the native reader left a ${formatId} table to the page: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}

async function parquetTable(path: string): Promise<{ file: Blob; reader: (name: string) => string }> {
    const reader = getFormat('parquet')?.duckdbReader;
    if (!reader) throw new Error('The Parquet reader is not registered.');
    return { file: await new TauriFileHandle(path).getFile(), reader };
}

/** `readableTable`, with the native reader for the formats the page parses in memory, past the page's limits. */
export async function readableTable(file: Blob, formatId: string): Promise<{ file: Blob; reader: (name: string) => string } | null> {
    if (!NATIVE_FORMATS.has(formatId)) return webReadableTable(file, formatId);
    if (file.size <= PARSED_TABLE_MAX_BYTES) {
        try {
            return await webReadableTable(file, formatId);
        } catch (error) {
            // Past 200,000 rows the page refuses the table; the native reader has no such limit.
            const copy = await nativeCopy(file, formatId);
            if (!copy) throw error;
            return parquetTable(copy);
        }
    }
    const copy = await nativeCopy(file, formatId);
    return copy ? parquetTable(copy) : webReadableTable(file, formatId);
}
