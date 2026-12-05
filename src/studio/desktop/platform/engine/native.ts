// The web's `EngineHandle` over the IDE's native DuckDB (src-tauri/src/domain/studio/engine.rs). Results
// arrive as Arrow IPC, the form DuckDB-WASM produces too, and are read with the web's own cell coercion, so
// a module sees the same column types and values from either engine.
import { invoke } from '@tauri-apps/api/core';
import { tableFromIPC, type Table } from 'apache-arrow';
import { coerceCell, coerceDecimal, decimalScaleOf, tableRows } from '@/lib/dataHub/engine/duckdb';
import type { ArrowPage, ColumnVector, EngineHandle, EngineQueryResult } from '@/lib/dataHub/engine/types';
import { diskOriginSettled } from '../fs/handles';
import { fsx } from '../fs/native';
import { NATIVE_SESSION } from './session';

export { NATIVE_SESSION, nativeSessionOf } from './session';

/** Bytes written to the engine per call, for files that only exist in memory. */
const SLICE = 8 * 1024 * 1024;

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    try {
        return await invoke<T>(command, args);
    } catch (error) {
        // Tauri rejects with the Rust error string; the web code expects an Error, as DuckDB-WASM throws.
        throw error instanceof Error ? error : new Error(String(error));
    }
}

/** The bytes of a raw command result, copied into this window: Arrow checks `instanceof`, and the reply comes from the IDE window. */
function ownBytes(reply: ArrayBuffer | number[]): Uint8Array<ArrayBuffer> {
    const view = new Uint8Array(reply as ArrayBuffer);
    const bytes = new Uint8Array(view.length);
    bytes.set(view);
    return bytes;
}

function column(table: Table, index: number): ColumnVector {
    const field = table.schema.fields[index];
    const scale = decimalScaleOf(field.type);
    const vector = table.getChildAt(index);
    const name = field.name;
    const type = String(field.type);
    if (!vector) return { name, type, length: table.numRows, get: () => null, isNull: () => true };
    return {
        name,
        type,
        length: table.numRows,
        get: (row) => (scale > 0 ? coerceDecimal(vector.get(row), scale) : coerceCell(vector.get(row))),
        isNull: (row) => !vector.isValid(row),
    };
}

/** True when the file on disk is still the one `file` was read from. */
async function unchanged(file: Blob): Promise<string | null> {
    const origin = await diskOriginSettled(file);
    if (!origin) return null;
    const stat = await fsx.statOrNull(origin.path).catch(() => null);
    return stat && stat.size === origin.size && stat.modifiedMs === origin.modifiedMs ? origin.path : null;
}

async function registerFile(name: string, file: Blob): Promise<void> {
    // A file read from the disk is copied there by Rust, without sending its bytes back.
    const source = await unchanged(file);
    if (source) return call('engine_copy_in', { name, source });
    const target = await call<string>('engine_register', { name });
    const session = await fsx.writeOpen(target, false);
    try {
        for (let offset = 0; offset < file.size; offset += SLICE) {
            await fsx.write(session, offset, new Uint8Array(await file.slice(offset, offset + SLICE).arrayBuffer()));
        }
        await fsx.writeClose(session);
    } catch (error) {
        await fsx.writeAbort(session).catch(() => {});
        throw error;
    }
}

export async function createNativeEngine(): Promise<EngineHandle> {
    const session = await call<number>('engine_open');
    const run = async (sql: string): Promise<Table> => tableFromIPC(ownBytes(await call<ArrayBuffer>('engine_query', { session, sql })));

    const handle: EngineHandle = {
        async query(sql): Promise<EngineQueryResult> {
            const table = await run(sql);
            const columns = table.schema.fields.map((f) => ({ name: f.name, type: String(f.type) }));
            return { columns, rowCount: table.numRows, rows: tableRows(table as never) };
        },
        async queryArrow(sql): Promise<ArrowPage> {
            const table = await run(sql);
            return { columns: table.schema.fields.map((_f, i) => column(table, i)), rowCount: table.numRows };
        },
        registerFile,
        async registerFileURL() {
            // Handled by the caller, which moves to the WebAssembly engine (lib/dataHub/engine/index.ts).
            throw new Error('The native data engine does not read files over the network.');
        },
        readFile: async (name) => ownBytes(await call<ArrayBuffer>('engine_read', { name })),
        dropFile: (name) => call('engine_drop', { name }),
        // A handle closed while its query runs (a cancelled job) stops the query too (docs/native-port/03 step 8).
        close: async () => {
            await call('engine_cancel', { session }).catch(() => {});
            return call('engine_close', { session });
        },
    };
    Object.defineProperty(handle, NATIVE_SESSION, { value: session });
    return handle;
}
