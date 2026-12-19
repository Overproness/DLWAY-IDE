// The desktop version of the web's lib/studio/systemUsage.ts: the computer's CPU, memory and GPUs, from DLWAY's own process
// (src-tauri application/commands/system_usage.rs).
import { invoke } from '@tauri-apps/api/core';

export { browserMachineFacts } from '../../../../vendor/lib/studio/systemUsage';
export type { GpuUsage, SystemUsage } from '../../../../vendor/lib/studio/systemUsage';
import type { SystemUsage } from '../../../../vendor/lib/studio/systemUsage';

export const systemUsageAvailable = true;

interface Reply {
    cpu_percent: number;
    cpu_cores: number;
    memory_used_bytes: number;
    memory_total_bytes: number;
    app_memory_bytes?: number | null;
    app_cpu_percent?: number | null;
    gpus: { name: string; load_percent?: number | null; memory_used_bytes?: number | null; memory_total_bytes?: number | null; source: string }[];
}

const orUndefined = <T,>(value: T | null | undefined): T | undefined => (value === null ? undefined : value);

export async function readSystemUsage(): Promise<SystemUsage | null> {
    try {
        const r = await invoke<Reply>('studio_system_usage');
        return {
            cpuPercent: r.cpu_percent,
            cpuCores: r.cpu_cores,
            memoryUsedBytes: r.memory_used_bytes,
            memoryTotalBytes: r.memory_total_bytes,
            appMemoryBytes: orUndefined(r.app_memory_bytes),
            appCpuPercent: orUndefined(r.app_cpu_percent),
            gpus: r.gpus.map((g) => ({
                name: g.name,
                loadPercent: orUndefined(g.load_percent),
                memoryUsedBytes: orUndefined(g.memory_used_bytes),
                memoryTotalBytes: orUndefined(g.memory_total_bytes),
                source: g.source,
            })),
        };
    } catch {
        return null;
    }
}
