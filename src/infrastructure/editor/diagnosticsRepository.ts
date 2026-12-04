// Logs, "Report Issue" and unsaved-file backups (src-tauri/src/application/commands/diagnostics.rs;
// docs/native-port/15 item 6).
import { invoke } from '../../tauri_bridge';

export interface FileBackup {
    path: string;
    content: string;
    savedAt: number;
}

export const logWrite = (level: 'error' | 'warn' | 'info', message: string) => invoke<void>('log_write', { level, message });
export const logsTail = (lines: number) => invoke<string>('logs_tail', { lines });
export const logsOpen = () => invoke<void>('logs_open');
export const backupWrite = (path: string, content: string) => invoke<void>('backup_write', { path, content });
export const backupRemove = (path: string) => invoke<void>('backup_remove', { path });
export const backupList = () => invoke<FileBackup[]>('backup_list');
export const backupClear = () => invoke<void>('backup_clear');
