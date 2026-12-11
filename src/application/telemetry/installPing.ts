// The anonymous install count: version, system and package type, and a random id made on this computer. Sent once per
// version, and only after the person saw the choice and left it on (first-run setup, or the update window). Nothing
// about their files, projects or account is in it.
import { version as APP_VERSION } from '../../../package.json';
import { installInfo } from '../../infrastructure/updater/installRepository';

export const SHARE_KEY = 'dlway.analytics.share';
const ID_KEY = 'dlway.analytics.install';
const SENT_KEY = 'dlway.analytics.sentVersion';
export const INSTALL_URL = 'https://dlway.org/api/downloads/install';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

export const sharingInstallCount = (storage: Store = localStorage) => storage.getItem(SHARE_KEY) === '1';
export function setSharingInstallCount(share: boolean, storage: Store = localStorage): void {
    storage.setItem(SHARE_KEY, share ? '1' : '0');
}

export async function sendInstallPing(storage: Store = localStorage, send: typeof fetch = fetch): Promise<boolean> {
    if (!sharingInstallCount(storage)) return false;
    const previous = storage.getItem(SENT_KEY);
    if (previous === APP_VERSION) return false;
    let install = storage.getItem(ID_KEY);
    if (!install) {
        install = crypto.randomUUID();
        storage.setItem(ID_KEY, install);
    }
    try {
        const info = await installInfo();
        // A simple request (text/plain): no preflight, and the server answers nothing that needs reading.
        const reply = await send(INSTALL_URL, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ install, version: APP_VERSION, kind: previous ? 'update' : 'install', ...info }) });
        if (reply.type !== 'opaque' && !reply.ok) return false;
        storage.setItem(SENT_KEY, APP_VERSION);
        return true;
    } catch {
        // Offline: tried again at the next start.
        return false;
    }
}
