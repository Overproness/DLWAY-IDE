// What the first-run setup (components/onboarding/FirstRunSetup.tsx) asks the Rust side.
import { invoke } from '@tauri-apps/api/core';

export interface GitInfo {
    found: boolean;
    path?: string;
    version?: string | null;
    /** DLWAY's own copy (downloaded when the computer had no Git). */
    own?: boolean;
    /** No Git yet; on Windows DLWAY is fetching its own copy. */
    downloading?: boolean;
}

export const ollamaRunning = () => invoke<boolean>('check_ollama_status');
export const ollamaModels = () => invoke<string[]>('list_provider_models', { provider: 'ollama' });
export const gitInfo = () => invoke<GitInfo>('ide_git_info');
/** Into the system keychain (Rust: domain/services/ai_keys.rs), never the page's storage. */
export const saveProviderKey = (name: string, value: string) => invoke<void>('save_api_key', { key: name, value });
