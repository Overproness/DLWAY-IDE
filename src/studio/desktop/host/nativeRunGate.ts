// A pipeline is run by one at a time (docs/native-port/19 part T3). Rust runs plans without this frame (the clock, a trigger, a terminal's
// `dlway run-pipeline`), each holding `.dlway/pipelines/<id>/native.lock`; this frame's own runs are marked in `frame.lock` for those to see.
//
//   • A run started here (the Run button, the scheduler, the agent, another pipeline) asks first, through the web's run gate
//     (lib/pipelines/runtime/runGate.ts): while the same pipeline is running without the Studio, it does not start, and says so.
//   • While a run of the project is going on here, `frame.lock` says so, so the native clock waits and a terminal says "DLWAY is running this pipeline now".
import { invoke } from '@tauri-apps/api/core';
import { currentFolder } from './project';

/** `domain::pipelines::run::Busy`. */
interface Busy {
    by: 'native' | 'studio';
    pid: string;
    since: number;
}

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** The sentence for a pipeline that is running without the Studio, or null. A lock the Studio itself holds is no one else's run. */
export function busySentence(busy: Busy | null): string | null {
    if (!busy || busy.by !== 'native') return null;
    return `This pipeline is running without the Studio${busy.since > 0 ? ` (since ${clock(busy.since)})` : ''}. Wait for it, or stop it in the Jobs panel.`;
}

export async function startNativeRunGate(): Promise<() => void> {
    const { setRunGate } = await import('@/lib/pipelines/runtime/runGate');
    const { listActiveRuns } = await import('@/lib/pipelines/runtime/coordinator');
    const { getActiveProjectId } = await import('@/lib/project-store');

    setRunGate(async (projectId, definitionId) => {
        const folder = currentFolder();
        if (!folder || projectId !== getActiveProjectId()) return null;
        return busySentence(await invoke<Busy | null>('pipelines_plan_busy', { root: folder, pipelineId: definitionId }).catch(() => null));
    });

    // The pipelines this frame is running, marked for the others. Looked at often (a run's start sends no event) and told to Rust only when they change.
    let told = '';
    let toldFolder = '';
    const mark = async () => {
        const folder = currentFolder();
        const projectId = getActiveProjectId();
        // The folder changed: what was marked in the old one goes (a mark there would stop its native runs until the app closes).
        if (toldFolder && toldFolder !== folder) {
            await invoke('pipelines_studio_runs', { root: toldFolder, running: [] }).catch(() => {});
            toldFolder = '';
            told = '';
        }
        if (!folder || !projectId) return;
        const running = [...new Set(listActiveRuns().filter((r) => r.projectId === projectId).map((r) => r.definitionId))].sort();
        const key = `${folder}\n${running.join(',')}`;
        if (key === told) return;
        told = key;
        toldFolder = folder;
        await invoke('pipelines_studio_runs', { root: folder, running }).catch(() => {
            told = '';
        });
    };
    const timer = setInterval(() => void mark(), 1_500);
    return () => {
        clearInterval(timer);
        setRunGate(null);
        const folder = currentFolder();
        if (folder) void invoke('pipelines_studio_runs', { root: folder, running: [] }).catch(() => {});
    };
}
