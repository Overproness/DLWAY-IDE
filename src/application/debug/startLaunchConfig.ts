import { useStore } from '../../store';
import { startDebugSession, stopDebugSession } from './sendDapRequest';

export interface LaunchConfig {
    name: string;
    type?: string;
    request?: string;
    program?: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    adapter_path?: string;
}

export async function startLaunchConfig(config: LaunchConfig): Promise<void> {
    // launch.json entries of VS Code's Python extension run on debugpy in the project's environment.
    if ((config.type === 'python' || config.type === 'debugpy') && config.program) {
        const { invoke } = await import('../../tauri_bridge');
        const { expectConfigurationOnInitialized } = await import('./bootstrapDebugRuntime');
        const root = useStore.getState().activeRoot;
        if (!root) throw new Error('Open the project folder first.');
        expectConfigurationOnInitialized();
        await invoke('debug_start_python', { root, program: config.program, args: config.args ?? [], cwd: config.cwd ?? root });
        useStore.getState().setDebugging(true, config.name);
        return;
    }
    await startDebugSession({ ...config } as Record<string, unknown>);
    useStore.getState().setDebugging(true, config.name);
    const { pushBreakpointsToAdapter } = await import('./bootstrapDebugRuntime');
    await pushBreakpointsToAdapter();
}

export async function stopLaunchConfig(): Promise<void> {
    await stopDebugSession();
}
