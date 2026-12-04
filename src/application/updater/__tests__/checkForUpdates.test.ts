import { beforeEach, describe, expect, it, vi } from 'vitest';

const log: string[] = [];
const repo = {
    findUpdate: vi.fn(),
    restartApp: vi.fn(async () => void log.push('restart')),
    askUser: vi.fn(),
    tellUser: vi.fn(async (_text: string, _kind?: string) => {}),
};
let tabs: { id: string; filename: string; path: string; isModified: boolean }[] = [];
const saveTab = vi.fn(async (id: string) => void log.push(`save ${id}`));

vi.mock('../../../infrastructure/updater/updaterRepository', () => repo);
vi.mock('../../../components/ToastManager', () => ({ showToast: () => {} }));
vi.mock('../../../store', () => ({ useStore: { getState: () => ({ tabs }) } }));
vi.mock('../../editor/saveFile', () => ({ saveTab }));

const { checkForUpdates } = await import('../checkForUpdates');

const update = () => ({
    version: '0.2.0',
    currentVersion: '0.1.0',
    download: vi.fn(async () => void log.push('download')),
    install: vi.fn(async () => void log.push('install')),
});
const file = (id: string, isModified: boolean, path = `D:/p/${id}.py`) => ({ id, filename: `${id}.py`, path, isModified });

beforeEach(() => {
    vi.clearAllMocks();
    log.length = 0;
    tabs = [];
});

describe('checkForUpdates', () => {
    it('says so when this is the latest version', async () => {
        repo.findUpdate.mockResolvedValue(null);
        await checkForUpdates();
        expect(repo.tellUser).toHaveBeenCalledWith(expect.stringContaining('latest version'));
        expect(repo.askUser).not.toHaveBeenCalled();
    });

    it('downloads nothing when the person says later', async () => {
        const next = update();
        repo.findUpdate.mockResolvedValue(next);
        repo.askUser.mockResolvedValueOnce(false);
        await checkForUpdates();
        expect(next.download).not.toHaveBeenCalled();
    });

    it('installs nothing when the person puts the restart off', async () => {
        tabs = [file('a', true)];
        repo.findUpdate.mockResolvedValue(update());
        repo.askUser.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        await checkForUpdates();
        expect(log).toEqual(['download']);
    });

    it('saves every modified file, not only the one on screen, before installing', async () => {
        tabs = [file('a', true), file('b', false), file('c', true)];
        repo.findUpdate.mockResolvedValue(update());
        repo.askUser.mockResolvedValue(true);
        await checkForUpdates();
        expect(log).toEqual(['download', 'save a', 'save c', 'install', 'restart']);
    });

    it('does not install over unsaved text that has no file', async () => {
        tabs = [file('a', true), file('notes', true, 'untitled:notes')];
        repo.findUpdate.mockResolvedValue(update());
        repo.askUser.mockResolvedValue(true);
        await checkForUpdates();
        expect(log).toEqual(['download']);
        expect(repo.tellUser).toHaveBeenCalledWith(expect.stringContaining('notes.py'));
    });

    it('does not install when a file cannot be saved', async () => {
        tabs = [file('a', true)];
        repo.findUpdate.mockResolvedValue(update());
        repo.askUser.mockResolvedValue(true);
        saveTab.mockRejectedValueOnce(new Error('disk full'));
        await checkForUpdates();
        expect(log).toEqual(['download']);
        expect(repo.tellUser).toHaveBeenCalledWith(expect.stringContaining('disk full'), 'error');
    });

    it('reports a failed check and can be run again', async () => {
        repo.findUpdate.mockRejectedValueOnce(new Error('no release file')).mockResolvedValueOnce(null);
        await checkForUpdates();
        expect(repo.tellUser).toHaveBeenCalledWith(expect.stringContaining('no release file'), 'error');
        await checkForUpdates();
        expect(repo.findUpdate).toHaveBeenCalledTimes(2);
    });
});
