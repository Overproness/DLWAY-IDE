import { afterEach, describe, expect, it, vi } from 'vitest';

// The window's answer arrives as a Tauri event; the test plays the Rust side.
let deliver: ((event: { payload: unknown }) => void) | null = null;
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (_name: string, handler: (event: { payload: unknown }) => void) => {
        deliver = handler;
        return () => {};
    },
}));

const posted: { message: string; objects: File[] }[] = [];
function fakeWebView(answer: (id: number, objects: File[]) => unknown) {
    const webview = {
        postMessageWithAdditionalObjects(message: string, objects: File[]) {
            posted.push({ message, objects: [...objects] });
            const reply = answer(JSON.parse(message).payload.id, [...objects]);
            if (reply) setTimeout(() => deliver?.({ payload: reply }), 5);
        },
    };
    const win = { chrome: { webview } } as unknown as Window;
    (win as unknown as { parent: Window }).parent = win;
    vi.stubGlobal('window', win);
}

afterEach(() => {
    vi.unstubAllGlobals();
    posted.length = 0;
});

describe('pickedPaths', () => {
    it('remembers the path the window gives for a dropped file, and makes readers wait for it', async () => {
        const { lookUpPaths } = await import('../pickedPaths');
        const { diskOriginSettled } = await import('../handles');
        const MB = 1024 * 1024;
        fakeWebView((id) => ({ id, files: [{ path: 'D:/data/big.csv', stat: { kind: 'file', size: MB, modifiedMs: 1234 } }, null] }));
        const dropped = new File([new Uint8Array(MB)], 'big.csv', { lastModified: 99 });
        const made = new File([new Uint8Array(MB)], 'made.txt', { lastModified: 98 });
        lookUpPaths([dropped, made]);
        // Asked before the answer is in: waits for it.
        expect(await diskOriginSettled(dropped)).toEqual({ path: 'D:/data/big.csv', size: MB, modifiedMs: 1234 });
        expect(posted).toHaveLength(1);
        expect(posted[0].objects.map((f) => f.name)).toEqual(['big.csv', 'made.txt']);
        // The string the Rust side reads (picked_paths.rs request_id).
        expect(JSON.parse(posted[0].message)).toMatchObject({ cmd: 'dlway|file-paths', payload: { id: 1 }, __TAURI_INVOKE_KEY__: 'dlway-file-paths' });
        // A file the page made has no path.
        expect(await diskOriginSettled(made)).toBeUndefined();
        // The Studio re-wraps dropped files (a folder entry's file()): same name, size and time count as the same file.
        const again = new File([await dropped.arrayBuffer()], 'big.csv', { lastModified: 99 });
        expect(await diskOriginSettled(again)).toEqual({ path: 'D:/data/big.csv', size: MB, modifiedMs: 1234 });
    });

    it('does not trust a path whose file has another size', async () => {
        const { lookUpPaths } = await import('../pickedPaths');
        const { diskOriginSettled } = await import('../handles');
        fakeWebView((id) => ({ id, files: [{ path: 'D:/data/other.csv', stat: { kind: 'file', size: 999, modifiedMs: 1 } }] }));
        const file = new File([new Uint8Array(2 * 1024 * 1024)], 'changed.csv', { lastModified: 7 });
        lookUpPaths([file]);
        expect(await diskOriginSettled(file)).toBeUndefined();
    });

    it('asks nothing where the window cannot tell paths, or for small files', async () => {
        const { lookUpPaths } = await import('../pickedPaths');
        vi.stubGlobal('window', { parent: {} });
        lookUpPaths([new File([new Uint8Array(2 * 1024 * 1024)], 'a.csv')]);
        expect(posted).toHaveLength(0);
        fakeWebView(() => null);
        lookUpPaths([new File(['a,b\n1,2\n'], 'small.csv')]);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(posted).toHaveLength(0);
    });
});
