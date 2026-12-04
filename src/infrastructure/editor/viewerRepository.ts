// The Tauri commands behind the IDE's viewers for files that are not text (src-tauri/src/application/commands/
// viewer.rs; docs/native-port/15 item 1).
import { invoke } from '../../tauri_bridge';

export type FileKind = 'text' | 'image' | 'pdf' | 'table' | 'model' | 'media' | 'binary';

export interface FileProbe {
    kind: FileKind;
    size: number;
    mime: string | null;
    reader: string | null;
}

export interface TablePage {
    columns: { name: string; type: string }[];
    rows: unknown[][];
    total: number;
    offset: number;
}

export const probeFile = (path: string) => invoke<FileProbe>('file_probe', { path });

/** The first `max` bytes of a file. */
export async function fileHead(path: string, max: number): Promise<Uint8Array> {
    const reply = await invoke<ArrayBuffer | number[]>('file_head', { path, max });
    return reply instanceof ArrayBuffer ? new Uint8Array(reply) : new Uint8Array(reply as number[]);
}

export const tablePage = (path: string, offset: number, limit: number) => invoke<TablePage>('table_page', { path, offset, limit });
export const modelSummary = (path: string) => invoke<Record<string, unknown>>('model_summary', { path });
