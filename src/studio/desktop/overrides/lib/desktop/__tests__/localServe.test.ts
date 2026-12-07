import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
let folder: string | null = null;
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('../../../../host/project', () => ({ currentFolder: () => folder }));

import { canServeLocally, serveProjectFile, stopServing } from '../../deploy/localServe';

beforeEach(() => {
    invoke.mockReset();
    folder = null;
});

describe('serving a run\'s ONNX file on this computer', () => {
    it('is offered only when a project folder is open', () => {
        expect(canServeLocally()).toBe(false);
        folder = 'D:\\proj';
        expect(canServeLocally()).toBe(true);
    });

    it('gives the native server the file\'s place in the folder, with the folder\'s own separators', async () => {
        invoke.mockResolvedValue({ id: 's1', url: 'http://127.0.0.1:5050', model: 'm', inputs: [], outputs: [], provider: 'cpu' });
        folder = 'D:\\proj\\';
        await expect(serveProjectFile('dlway/runs/run_1/model.onnx')).resolves.toEqual({ id: 's1', url: 'http://127.0.0.1:5050' });
        expect(invoke).toHaveBeenCalledWith('serve_onnx_start', { model: 'D:\\proj\\dlway\\runs\\run_1\\model.onnx', port: null, device: null });
        folder = '/home/me/proj';
        await serveProjectFile('dlway/runs/run_1/model.onnx');
        expect(invoke).toHaveBeenLastCalledWith('serve_onnx_start', { model: '/home/me/proj/dlway/runs/run_1/model.onnx', port: null, device: null });
    });

    it('says why in a sentence when there is no folder or the server refuses', async () => {
        await expect(serveProjectFile('a/model.onnx')).rejects.toThrow('Open the project folder');
        folder = '/p';
        invoke.mockRejectedValue('/p/a/model.onnx is not there.');
        await expect(serveProjectFile('a/model.onnx')).rejects.toThrow('/p/a/model.onnx is not there.');
    });

    it('stops a server by its id', async () => {
        invoke.mockResolvedValue(true);
        await stopServing('s1');
        expect(invoke).toHaveBeenCalledWith('serve_onnx_stop', { id: 's1' });
    });
});
