// Desktop version of the web's lib/idb/diskHandles.ts.
//
// The browser keeps a project's folder handle in IndexedDB and asks permission again after a reload.
// On the desktop a project *is* the folder open in the IDE: the handle is rebuilt from the folder path
// when asked for, and permission is always granted. A handle object cannot be stored (structured clone
// drops its methods), so only the path is remembered.
import { TauriDirectoryHandle } from '../../../platform/fs/handles';
import { folderForProject, rememberProjectFolder } from '../../../host/project';

export type FileSystemPermissionState = 'granted' | 'denied' | 'prompt';

export interface FileSystemHandlePermissions {
    queryPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<FileSystemPermissionState>;
    requestPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<FileSystemPermissionState>;
}

export type PermissionedDirectoryHandle = FileSystemDirectoryHandle & FileSystemHandlePermissions;

export async function putDiskHandle(projectId: string, handle: FileSystemDirectoryHandle): Promise<void> {
    const path = (handle as unknown as { path?: string }).path;
    if (path) rememberProjectFolder(projectId, path);
}

export async function getDiskHandle(projectId: string): Promise<FileSystemDirectoryHandle | null> {
    const path = folderForProject(projectId);
    return path ? (new TauriDirectoryHandle(path) as unknown as FileSystemDirectoryHandle) : null;
}

export async function deleteDiskHandle(_projectId?: string): Promise<void> {
    // The folder stays the project's folder for as long as it is open in the IDE.
}
