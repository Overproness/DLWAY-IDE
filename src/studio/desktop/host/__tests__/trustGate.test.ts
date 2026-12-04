import { describe, expect, it } from 'vitest';
import { whileTrusted } from '../trustGate';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function world(folder: string | null, trusted: Set<string>) {
    const folderListeners = new Set<() => void>();
    const trustListeners = new Set<() => void>();
    const w = {
        folder,
        trusted,
        started: 0,
        stopped: 0,
        deps: {
            currentFolder: () => w.folder,
            onFolderChange: (l: () => void) => (folderListeners.add(l), () => folderListeners.delete(l)),
            trustStatus: async (root: string) => w.trusted.has(root),
            onTrustChanged: (l: () => void) => (trustListeners.add(l), () => trustListeners.delete(l)),
        },
        switchTo(root: string | null) {
            w.folder = root;
            folderListeners.forEach((l) => l());
        },
        trust(root: string, yes: boolean) {
            if (yes) w.trusted.add(root);
            else w.trusted.delete(root);
            trustListeners.forEach((l) => l());
        },
        start: async () => {
            w.started += 1;
            return () => void (w.stopped += 1);
        },
    };
    return w;
}

describe('whileTrusted', () => {
    it('does not start in an untrusted folder, and starts once it is trusted', async () => {
        const w = world('D:/foreign', new Set());
        const dispose = whileTrusted(w.start, w.deps);
        await settle();
        expect(w.started).toBe(0);
        w.trust('D:/foreign', true);
        await settle();
        expect(w.started).toBe(1);
        w.trust('D:/foreign', false);
        await settle();
        expect(w.stopped).toBe(1);
        dispose();
    });

    it('stops when the Studio moves to an untrusted folder and runs with no folder', async () => {
        const w = world(null, new Set(['D:/mine']));
        const dispose = whileTrusted(w.start, w.deps);
        await settle();
        expect(w.started).toBe(1);
        w.switchTo('D:/mine');
        await settle();
        expect([w.started, w.stopped]).toEqual([1, 0]);
        w.switchTo('E:/other');
        await settle();
        expect(w.stopped).toBe(1);
        dispose();
        expect(w.stopped).toBe(1);
    });

    it('stops on dispose', async () => {
        const w = world('D:/mine', new Set(['D:/mine']));
        const dispose = whileTrusted(w.start, w.deps);
        await settle();
        dispose();
        await settle();
        expect([w.started, w.stopped]).toEqual([1, 1]);
    });
});
