import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../infrastructure/updater/installRepository', () => ({ installInfo: async () => ({ os: 'linux', arch: 'x86_64', package: 'rpm', distro: 'fedora' }) }));

const { sendInstallPing, setSharingInstallCount } = await import('../installPing');

const storage = () => {
    const values: Record<string, string> = {};
    return { getItem: (k: string) => values[k] ?? null, setItem: (k: string, v: string) => void (values[k] = v) };
};

describe('the install count', () => {
    it('sends nothing until the person agreed', async () => {
        const send = vi.fn();
        const store = storage();
        expect(await sendInstallPing(store, send as unknown as typeof fetch)).toBe(false);
        setSharingInstallCount(false, store);
        expect(await sendInstallPing(store, send as unknown as typeof fetch)).toBe(false);
        expect(send).not.toHaveBeenCalled();
    });

    it('sends the system and a random id once per version', async () => {
        const send = vi.fn(async (_url: string, _init: RequestInit) => ({ type: 'opaque', ok: false }));
        const store = storage();
        setSharingInstallCount(true, store);
        expect(await sendInstallPing(store, send as unknown as typeof fetch)).toBe(true);
        expect(await sendInstallPing(store, send as unknown as typeof fetch)).toBe(false);
        expect(send).toHaveBeenCalledTimes(1);
        const body = JSON.parse(String(send.mock.calls[0][1].body));
        expect(Object.keys(body).sort()).toEqual(['arch', 'distro', 'install', 'kind', 'os', 'package', 'version']);
        expect(body).toMatchObject({ kind: 'install', package: 'rpm' });
    });
});
