// The Studio's data-source accounts and data settings, as the IDE's settings page changes them (docs/native-port/14
// step 3, docs/mvs/modules/21-settings.md). Keys go to the system keychain under the names the Studio's own routes use
// (src/studio/desktop/api/kaggle.ts, platform/net/huggingface.ts); what is not secret is kept in the page storage the
// Studio frame shares with this window (same origin), under the Studio's own keys, so both sides read one value.
import { invoke } from '@tauri-apps/api/core';

const KAGGLE_SECRET = 'dlway.studio.kaggle';
const KAGGLE_META = 'dlway.desktop.kaggle';
const HF_SECRET = 'dlway.studio.huggingface';
const HF_META = 'dlway.desktop.huggingface';
/** lib/net/dataSaverSetting.ts in the web Studio. */
const DATA_SAVER_KEY = 'dlway:data-saver';

const secretHas = (name: string) => invoke<boolean>('secret_has', { name }).catch(() => false);

function readJson<T>(key: string): T | null {
    try {
        return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
    } catch {
        return null;
    }
}

export interface AccountState {
    saved: boolean;
    /** Who the key belongs to, when known. */
    user: string | null;
    updatedAt: string | null;
}

export async function kaggleState(): Promise<AccountState> {
    const meta = readJson<{ username: string | null; updatedAt: string }>(KAGGLE_META);
    return { saved: !!meta && (await secretHas(KAGGLE_SECRET)), user: meta?.username ?? null, updatedAt: meta?.updatedAt ?? null };
}

/** A KGAT_ token on its own, or a legacy key with its username (the pair Kaggle's Basic authentication takes). */
export async function saveKaggle(key: string, username: string | null): Promise<void> {
    const trimmed = key.trim();
    const token = trimmed.startsWith('KGAT_');
    if (!trimmed) throw new Error('Enter your Kaggle API key.');
    if (!token && !username?.trim()) throw new Error('A Kaggle username is needed with a legacy API key (tokens start with KGAT_).');
    await invoke('secret_set', { name: KAGGLE_SECRET, value: token ? trimmed : JSON.stringify({ username: username!.trim(), key: trimmed }) });
    localStorage.setItem(KAGGLE_META, JSON.stringify({ username: username?.trim() || null, token, lastTestedAt: null, lastTestStatus: null, lastTestMessage: null, updatedAt: new Date().toISOString() }));
}

export async function removeKaggle(): Promise<void> {
    await invoke('secret_delete', { name: KAGGLE_SECRET }).catch(() => {});
    localStorage.removeItem(KAGGLE_META);
}

export async function huggingFaceState(): Promise<AccountState> {
    const meta = readJson<{ account?: { name: string }; updatedAt: string }>(HF_META);
    return { saved: !!meta && (await secretHas(HF_SECRET)), user: meta?.account?.name ?? null, updatedAt: meta?.updatedAt ?? null };
}

export async function saveHuggingFace(token: string): Promise<void> {
    const trimmed = token.trim();
    if (!trimmed) throw new Error('Enter a Hugging Face access token.');
    await invoke('secret_set', { name: HF_SECRET, value: trimmed });
    localStorage.setItem(HF_META, JSON.stringify({ via: 'token', updatedAt: new Date().toISOString() }));
}

export async function removeHuggingFace(): Promise<void> {
    await invoke('secret_delete', { name: HF_SECRET }).catch(() => {});
    localStorage.removeItem(HF_META);
}

/** null: follow the connection (the Studio's default); true or false: always on or off. */
export function dataSaver(): boolean | null {
    const value = localStorage.getItem(DATA_SAVER_KEY);
    return value === 'on' ? true : value === 'off' ? false : null;
}

export function setDataSaver(value: boolean | null): void {
    if (value === null) localStorage.removeItem(DATA_SAVER_KEY);
    else localStorage.setItem(DATA_SAVER_KEY, value ? 'on' : 'off');
}

export interface InferenceRuntime {
    available: boolean;
    installed: boolean;
    version: string;
    kind: string | null;
    path: string | null;
    loaded: boolean;
}

/** ONNX Runtime for native inference (docs/native-port/08). */
export const inferenceRuntime = () => invoke<InferenceRuntime>('infer_runtime');
export const installInferenceRuntime = () => invoke<InferenceRuntime>('infer_runtime_install');

/** Where secrets are kept: the system keychain, or (Linux without a Secret Service) a file only the user can read. */
export const secretBackend = () => invoke<'keychain' | 'file'>('secret_backend').catch(() => 'keychain' as const);
