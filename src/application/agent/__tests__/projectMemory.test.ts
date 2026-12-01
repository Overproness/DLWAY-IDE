import { beforeEach, describe, expect, it, vi } from 'vitest';

const files = new Map<string, string>();
let unreadable = false;

vi.mock('../../../tauri_bridge', () => ({
    invoke: vi.fn(async (command: string, args: { path: string; content?: string }) => {
        if (command === 'list_directory') {
            return [...files.keys()]
                .filter((p) => p.startsWith(`${args.path}/`))
                .map((p) => ({ name: p.slice(args.path.length + 1) }));
        }
        if (command === 'read_file') {
            if (unreadable || !files.has(args.path)) throw new Error('cannot read');
            return files.get(args.path);
        }
        if (command === 'write_file') files.set(args.path, args.content ?? '');
        return undefined;
    }),
}));
vi.mock('../../../store', () => ({ useStore: { getState: () => ({ setProjectMemory: () => { } }) } }));

import { appendProjectMemory } from '../projectMemory';

describe('appendProjectMemory', () => {
    beforeEach(() => {
        files.clear();
        unreadable = false;
    });

    it('creates MEMORY.md, then appends to it without losing entries', async () => {
        await Promise.all([appendProjectMemory('/w', 'first'), appendProjectMemory('/w', 'second')]);
        expect(files.get('/w/MEMORY.md')).toBe('first\n\nsecond\n');
    });

    it('does not overwrite a log it cannot read', async () => {
        files.set('/w/MEMORY.md', 'keep me');
        unreadable = true;
        await expect(appendProjectMemory('/w', 'new')).rejects.toThrow();
        expect(files.get('/w/MEMORY.md')).toBe('keep me');
    });

    it('writes beside src-tauri, not inside it', async () => {
        await appendProjectMemory('/w/src-tauri', 'note');
        expect([...files.keys()]).toEqual(['/w/MEMORY.md']);
    });
});
