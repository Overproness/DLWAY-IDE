import { describe, expect, it, vi } from 'vitest';

const state = { packages: ['numpy', 'pandas'] as string[], installed: [] as string[][] };
vi.mock('@tauri-apps/api/core', () => ({
    invoke: async (command: string, args: { specs?: string[] }) => {
        if (command === 'pyenv_env_current') return { name: 'pytorch', python: 'D:\\envs\\pytorch\\python.exe' };
        if (command === 'pyenv_packages') return state.packages.map((name) => ({ name }));
        if (command === 'pyenv_install') {
            state.installed.push(args.specs ?? []);
            state.packages.push(...(args.specs ?? []));
            return null;
        }
        return null;
    },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
vi.mock('../../../../host/project', () => ({ currentFolder: () => 'D:\\proj' }));
const stored = new Map<string, string>();
vi.stubGlobal('window', {
    localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) },
    dispatchEvent: () => true,
});

describe('prepflowRuntime', () => {
    it('names the packages PrepFlow needs that the environment lacks, whatever their spelling', async () => {
        const { missingPackages } = await import('../prepflowRuntime');
        expect(missingPackages(['NumPy', 'pandas', 'scikit_learn', 'scipy'])).toEqual(['imbalanced-learn', 'nltk', 'rapidfuzz']);
        expect(missingPackages(['numpy', 'pandas', 'scikit-learn', 'Imbalanced_Learn', 'scipy', 'nltk', 'RapidFuzz'])).toEqual([]);
    });

    it('offers to install what is missing, remembers "Use the browser" per environment, and runs in Python after installing', async () => {
        const runtime = await import('../prepflowRuntime');
        await runtime.check('D:\\proj');
        expect(runtime.prepFlowPython().check).toMatchObject({ target: 'browser', env: { name: 'pytorch' }, missing: ['scikit-learn', 'imbalanced-learn', 'scipy', 'nltk', 'rapidfuzz'] });

        expect(runtime.declinedInstall('D:\\envs\\pytorch\\python.exe')).toBe(false);
        runtime.declineInstall('D:\\envs\\pytorch\\python.exe');
        expect(runtime.declinedInstall('D:\\envs\\pytorch\\python.exe')).toBe(true);
        expect(runtime.declinedInstall('D:\\envs\\other\\python.exe')).toBe(false);

        expect(await runtime.installPrepFlowPackages()).toBe(true);
        expect(state.installed).toEqual([['scikit-learn', 'imbalanced-learn', 'scipy', 'nltk', 'rapidfuzz']]);
        expect(runtime.prepFlowPython().check).toMatchObject({ target: 'remote', missing: [] });
        expect(runtime.prepFlowPython().installing).toBeNull();
    });
});
