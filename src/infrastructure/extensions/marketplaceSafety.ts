/**
 * Open VSX safety data from the backend (adapter).
 */
import { invoke } from '../../tauri_bridge';
import type { ExtensionSafetyInfo } from '../../domain/extensions/extensionSafety';

export interface BlockedExtension {
    id: string;
    kind: string;
    date: string;
}

export function fetchExtensionSafety(publisher: string, name: string, version?: string): Promise<ExtensionSafetyInfo> {
    return invoke<ExtensionSafetyInfo>('get_extension_safety', { publisher, name, version: version || null });
}

let blocklist: Promise<BlockedExtension[]> | null = null;

/** Extensions Microsoft removed from its Marketplace (cached for the session). */
export function fetchExtensionBlocklist(): Promise<BlockedExtension[]> {
    blocklist ??= invoke<BlockedExtension[]>('get_extension_blocklist').catch(() => {
        blocklist = null; // retry next time
        return [];
    });
    return blocklist;
}

/** Install from Open VSX; the backend refuses blocked, tampered or unverifiable downloads. */
export function installFromOpenVsx(publisher: string, name: string, version: string): Promise<any> {
    return invoke('install_extension', { publisher, name, version });
}
