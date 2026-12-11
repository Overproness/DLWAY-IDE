import { beforeEach, describe, expect, it, vi } from 'vitest';

const log: string[] = [];
const repo = { findUpdate: vi.fn(), restartApp: vi.fn(async () => void log.push('restart')) };
let tabs: { id: string; filename: string; path: string; isModified: boolean }[] = [];
const saveTab = vi.fn(async (id: string) => void log.push(`save ${id}`));

vi.mock('../../../infrastructure/updater/updaterRepository', () => repo);
vi.mock('../../../store', () => ({ useStore: { getState: () => ({ tabs }) } }));
vi.mock('../../editor/saveFile', () => ({ saveTab }));

const load = () => import('../checkForUpdates');

const update = () => ({
    version: '0.2.0',
    currentVersion: '0.1.0',
    notes: '- Notebooks',
    date: null,
    download: vi.fn(async (progress: (received: number, total: number) => void) => {
        progress(50, 100);
        progress(100, 100);
        log.push('download');
    }),
    install: vi.fn(async () => void log.push('install')),
});
const file = (id: string, isModified: boolean, path = `D:/p/${id}.py`) => ({ id, filename: `${id}.py`, path, isModified });
const storage = (values: Record<string, string> = {}) => ({ getItem: (k: string) => values[k] ?? null, setItem: (k: string, v: string) => void (values[k] = v) });

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    log.length = 0;
    tabs = [];
});

describe('updating', () => {
    it('says when this is the latest version', async () => {
        const updater = await load();
        repo.findUpdate.mockResolvedValue(null);
        await updater.checkForUpdates();
        expect(updater.updateState().phase).toBe('latest');
    });

    it('offers a new version with its notes and downloads only when asked', async () => {
        const updater = await load();
        const next = update();
        repo.findUpdate.mockResolvedValue(next);
        await updater.checkForUpdates();
        expect(updater.updateState()).toMatchObject({ phase: 'available', version: '0.2.0', notes: '- Notebooks' });
        expect(next.download).not.toHaveBeenCalled();
        await updater.downloadUpdate();
        expect(updater.updateState()).toMatchObject({ phase: 'ready', received: 100, total: 100 });
        expect(log).toEqual(['download']);
    });

    it('saves every modified file, not only the one on screen, before installing', async () => {
        const updater = await load();
        tabs = [file('a', true), file('b', false), file('c', true)];
        repo.findUpdate.mockResolvedValue(update());
        await updater.checkForUpdates();
        await updater.downloadUpdate();
        await updater.installUpdate();
        expect(log).toEqual(['download', 'save a', 'save c', 'install', 'restart']);
    });

    it('does not install over unsaved text that has no file, and says which', async () => {
        const updater = await load();
        tabs = [file('a', true), file('notes', true, 'untitled:notes')];
        repo.findUpdate.mockResolvedValue(update());
        await updater.checkForUpdates();
        await updater.downloadUpdate();
        await updater.installUpdate();
        expect(log).toEqual(['download']);
        expect(updater.updateState()).toMatchObject({ phase: 'ready', message: expect.stringContaining('notes.py') });
    });

    it('does not install when a file cannot be saved', async () => {
        const updater = await load();
        tabs = [file('a', true)];
        repo.findUpdate.mockResolvedValue(update());
        saveTab.mockRejectedValueOnce(new Error('disk full'));
        await updater.checkForUpdates();
        await updater.downloadUpdate();
        await updater.installUpdate();
        expect(log).toEqual(['download']);
        expect(updater.updateState()).toMatchObject({ phase: 'error', message: 'disk full' });
    });

    it('reports a failed check and can be run again', async () => {
        const updater = await load();
        repo.findUpdate.mockRejectedValueOnce(new Error('no release file')).mockResolvedValueOnce(null);
        await updater.checkForUpdates();
        expect(updater.updateState()).toMatchObject({ phase: 'error', message: 'no release file' });
        await updater.checkForUpdates();
        expect(updater.updateState().phase).toBe('latest');
    });

    it('checks at start only when turned on, and at most once a day', async () => {
        const updater = await load();
        repo.findUpdate.mockResolvedValue(update());
        await updater.checkOnStart(storage(), 10_000_000_000);
        expect(repo.findUpdate).not.toHaveBeenCalled();
        const on = storage({ [updater.AUTO_CHECK_KEY]: '1' });
        await updater.checkOnStart(on, 10_000_000_000);
        await updater.checkOnStart(on, 10_000_000_000 + 60_000);
        expect(repo.findUpdate).toHaveBeenCalledTimes(1);
        expect(updater.updateState()).toMatchObject({ phase: 'closed', announce: true, version: '0.2.0' });
    });
});
