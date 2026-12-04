import { describe, expect, it, vi } from 'vitest';
import { parseUntrusted, trustAware, UNTRUSTED_EVENT } from '../tauri/untrusted';

describe('untrusted refusals', () => {
    it('reads the folder and the message', () => {
        expect(parseUntrusted('untrusted|D:\\proj|Trust it first.')).toEqual({ folder: 'D:\\proj', message: 'Trust it first.' });
        expect(parseUntrusted(new Error('untrusted|/home/a|x'))).toEqual({ folder: '/home/a', message: 'x' });
        expect(parseUntrusted('some other failure')).toBeNull();
        expect(parseUntrusted(undefined)).toBeNull();
    });

    it('announces the refusal and gives back only the message', async () => {
        const events: string[] = [];
        const target = new EventTarget();
        vi.stubGlobal('window', Object.assign(target, { parent: undefined as unknown }));
        (window as unknown as { parent: unknown }).parent = window;
        window.addEventListener(UNTRUSTED_EVENT, (e) => events.push((e as CustomEvent<string>).detail));
        const refused = trustAware(async () => Promise.reject('untrusted|D:/p|Trust the folder first.'));
        await expect(refused()).rejects.toBe('Trust the folder first.');
        expect(events).toEqual(['D:/p']);
        const other = trustAware(async () => Promise.reject('disk full'));
        await expect(other()).rejects.toBe('disk full');
        const fine = trustAware(async (n: number) => n * 2);
        await expect(fine(21)).resolves.toBe(42);
        vi.unstubAllGlobals();
    });
});
