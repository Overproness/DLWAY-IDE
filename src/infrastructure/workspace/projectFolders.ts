// A project's folder on disk: whether it is there, show it in the file manager, move it to the Trash
// (src-tauri application/commands/project_folders.rs, editor.rs path_exists).
import { invoke } from '@tauri-apps/api/core';

export const folderExists = (path: string): Promise<boolean> => invoke<boolean>('path_exists', { path }).catch(() => false);

export const revealFolder = (path: string): Promise<void> => invoke('project_reveal', { path });

export const moveFolderToTrash = (path: string): Promise<void> => invoke('project_move_to_trash', { path });
