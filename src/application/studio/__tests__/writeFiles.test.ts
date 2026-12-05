import { beforeEach, describe, expect, it, vi } from 'vitest';

// The project folder, in memory.
const disk = new Map<string, string>();
const confirmed = vi.fn(async () => false);

vi.mock('../../../tauri_bridge', () => ({
    invoke: vi.fn(async (command: string, args: { path: string; content?: string }) => {
        if (command === 'path_exists') return disk.has(args.path);
        if (command === 'read_file') return disk.get(args.path);
        if (command === 'write_file_content') disk.set(args.path, args.content ?? '');
        return undefined;
    }),
}));
vi.mock('../../../infrastructure/tauri/confirm', () => ({ confirmed }));
vi.mock('../../../infrastructure/workspace/trust', () => ({ trustAware: (f: unknown) => f }));
vi.mock('@tauri-apps/api/core', () => ({ Channel: class {}, invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock('../../../store', () => ({ useStore: { getState: () => ({ activeRoot: '/project', refreshFileTree: async () => {} }), subscribe: () => () => {} } }));
vi.mock('../../editor/openFile', () => ({ openFile: vi.fn() }));
vi.mock('../studioViews', () => ({ openStudioModule: vi.fn() }));
vi.mock('../../python/pythonStore', () => ({ usePythonStore: { getState: () => ({}), subscribe: () => () => {} } }));
vi.mock('../../python/runFile', () => ({ openPythonView: vi.fn() }));
vi.mock('../aiChoice', () => ({ currentAiChoice: vi.fn(), watchAiChoice: vi.fn() }));

const stored = new Map<string, string>();
vi.stubGlobal('window', {});
vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) });

const FILE = '/project/generated_model.js';
const write = async (content: string) => {
    const { ideBridge } = await import('../ideBridge');
    await ideBridge.writeFiles({ 'generated_model.js': content }, []);
};

describe('the Studio writing project files', () => {
    beforeEach(() => {
        disk.clear();
        stored.clear();
        confirmed.mockClear();
    });

    it('rewrites a file it wrote itself without asking', async () => {
        await write('two layers');
        await write('three layers');
        expect(confirmed).not.toHaveBeenCalled();
        expect(disk.get(FILE)).toBe('three layers');
    });

    it('asks before replacing a file somebody else changed, and keeps it when refused', async () => {
        await write('two layers');
        disk.set(FILE, 'two layers\n// edited by hand');
        await expect(write('three layers')).rejects.toThrow('Nothing was written');
        expect(confirmed).toHaveBeenCalledTimes(1);
        expect(disk.get(FILE)).toBe('two layers\n// edited by hand');
    });

    it('asks before replacing a file it has no record of, then not again', async () => {
        disk.set(FILE, 'written by somebody else');
        confirmed.mockResolvedValueOnce(true);
        await write('two layers');
        await write('three layers');
        expect(confirmed).toHaveBeenCalledTimes(1);
        expect(disk.get(FILE)).toBe('three layers');
    });
});
